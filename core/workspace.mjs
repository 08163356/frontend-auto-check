/**
 * Personal workspace: an isolated directory per <user>/<session>, overlaid on the
 * main suite. A contributor does not need a local clone of the case repository:
 * the MCP pushes YAML / primitive modules straight into their own workspace.
 *
 * Only this directory is written; mainline cases, primitives and baselines are never touched.
 * Inactive workspaces are swept after a configurable TTL.
 */
import fs from 'node:fs'
import path from 'node:path'
import { safeLabel } from './labels.mjs'

export const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/i

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code })

function allowRules(cfg) {
  const max = cfg.limits.maxFileBytes
  return [
    { re: /^cases\/[\w\u4e00-\u9fa5./-]+\.ya?ml$/i, max },
    { re: /^primitives\/[\w.-]+\.mjs$/i, max },
    { re: /^fixtures\/[\w\u4e00-\u9fa5./ -]+$/i, max: Math.max(max, 8 * 1024 * 1024) },
  ]
}

export function dirOf(user, session, base) {
  if (!NAME_RE.test(String(user || ''))) throw bad(`invalid user: ${user}`)
  if (!NAME_RE.test(String(session || ''))) throw bad(`invalid session: ${session}`)
  return path.join(base, String(user).toLowerCase(), String(session).toLowerCase())
}

const readMeta = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.meta.json'), 'utf8')) } catch { return null }
}

export function writeMeta(dir, patch) {
  const now = new Date().toISOString()
  const prev = readMeta(dir) || { createdAt: now }
  const meta = { ...prev, ...patch, updatedAt: now }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  return meta
}

export function listFiles(dir) {
  const out = []
  const walk = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name !== '.meta.json') out.push(path.relative(dir, full).replaceAll('\\', '/'))
    }
  }
  walk(dir)
  return out.sort()
}

const unquote = (s) => String(s || '').trim().replace(/^['"]|['"]$/g, '')
const readContributors = (text) => {
  const inline = text.match(/^contributors:\s*\[([^\]]*)\]\s*$/m)
  if (inline) return inline[1].split(',').map(unquote).filter(Boolean)
  const block = text.match(/^contributors:\s*\n((?:\s+-\s*[^\n]+\n?)*)/m)
  if (block) return block[1].split('\n').map((l) => unquote(l.replace(/^\s*-\s*/, ''))).filter(Boolean)
  return []
}
const insertAfterTitle = (text, rows) => {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n')
  const at = lines.findIndex((l) => /^title:\s*/.test(l))
  lines.splice(at >= 0 ? at + 1 : 0, 0, ...rows)
  return lines.join('\n')
}
const setContributors = (text, list) => {
  const inline = /^contributors:\s*\[[^\]]*\]\s*$/m
  if (inline.test(text)) return text.replace(inline, `contributors: [${list.join(', ')}]`)
  const block = /^contributors:\s*\n(?:\s+-\s*[^\n]+\n?)*/m
  if (block.test(text)) return text.replace(block, `contributors:\n${list.map((x) => `  - ${x}`).join('\n')}\n`)
  return insertAfterTitle(text, [`contributors: [${list.join(', ')}]`])
}

/** Stamp authorship/module onto a pushed case. Existing author is preserved; a new editor is appended to contributors. */
export function stampCaseYaml(text, { author, module }) {
  let out = String(text || '').replace(/\r\n/g, '\n')
  const current = unquote((out.match(/^author:\s*(.+?)\s*$/m) || [])[1])
  if (!current) out = insertAfterTitle(out, [`author: ${author}`])
  else if (current !== author) {
    const cs = readContributors(out)
    if (!cs.includes(current)) cs.unshift(current)
    if (!cs.includes(author)) cs.push(author)
    out = setContributors(out, cs)
  }
  if (!/^module:\s*\S/m.test(out)) out = insertAfterTitle(out, [`module: ${safeLabel(module, 24)}`])
  return out + (out.endsWith('\n') ? '' : '\n')
}

const readCasePeople = (text) => ({
  author: unquote((String(text || '').match(/^author:\s*(.+?)\s*$/m) || [])[1]),
  contributors: readContributors(String(text || '')),
})

/**
 * Push files into a workspace.
 * @param {object} p { cfg, user, session, files:[{path, base64}], replace, acceptance, feature, module, author, validate }
 *   validate: optional async (dir) => { ok, errors, warnings, overlay } — provided by the adapter.
 */
export function push(p) {
  const { cfg, user, session } = p
  const base = cfg.__workspacesDir
  const dir = dirOf(user, session, base)
  if (!Array.isArray(p.files) || !p.files.length) throw bad('files must be a non-empty array of {path, base64}')
  const authorName = String(p.author || user || '').toLowerCase()
  const moduleName = safeLabel(p.module || p.feature || session, 24)
  const rules = allowRules(cfg)
  const rejected = [], accepted = []
  for (const f of p.files) {
    const rel = String(f?.path || '').replaceAll('\\', '/').replace(/^\/+/, '')
    const rule = rules.find((a) => a.re.test(rel))
    if (!rel || rel.includes('..') || path.isAbsolute(rel) || !rule) { rejected.push({ path: rel, reason: 'only cases/**/*.yaml, primitives/*.mjs, fixtures/** are allowed' }); continue }
    const buf = Buffer.from(String(f.base64 || ''), 'base64')
    if (buf.length > rule.max) { rejected.push({ path: rel, reason: `exceeds ${Math.round(rule.max / 1024)}KB` }); continue }
    accepted.push({ rel, buf, yaml: /^cases\/.*\.ya?ml$/i.test(rel) })
  }
  if (p.replace && fs.existsSync(dir)) {
    for (const rel of listFiles(dir)) fs.rmSync(path.join(dir, rel), { force: true })
  }
  const existing = new Set(fs.existsSync(dir) ? listFiles(dir) : [])
  const total = new Set([...existing, ...accepted.map((a) => a.rel)])
  if (total.size > cfg.limits.maxFilesPerWorkspace) throw bad(`workspace would exceed ${cfg.limits.maxFilesPerWorkspace} files`)
  for (const a of accepted) {
    const full = path.join(dir, a.rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, a.yaml ? Buffer.from(stampCaseYaml(a.buf.toString('utf8'), { author: authorName, module: moduleName }), 'utf8') : a.buf)
  }
  const people = accepted.filter((a) => a.yaml).map((a) => readCasePeople(fs.readFileSync(path.join(dir, a.rel), 'utf8')))
  const primaryAuthor = people.find((x) => x.author)?.author || authorName
  const contributors = [...new Set([...people.flatMap((x) => [x.author, ...x.contributors]), ...(readMeta(dir)?.contributors || []), authorName])]
    .filter((x) => x && x !== primaryAuthor)
  const patch = { user: String(user).toLowerCase(), session: String(session).toLowerCase(), author: primaryAuthor, contributors, module: moduleName, files: listFiles(dir) }
  if (Array.isArray(p.acceptance)) patch.acceptance = p.acceptance
  if (p.feature) patch.feature = String(p.feature).slice(0, 2000)
  const meta = writeMeta(dir, patch)
  return { dir, module: moduleName, author: primaryAuthor, contributors, written: accepted.map((a) => a.rel), rejected, meta }
}

export function get(cfg, user, session) {
  const dir = dirOf(user, session, cfg.__workspacesDir)
  if (!fs.existsSync(dir)) throw bad(`workspace not found: ${user}/${session}`, 404)
  return { dir, meta: readMeta(dir) || {}, files: listFiles(dir) }
}

export function list(cfg, user) {
  const base = cfg.__workspacesDir
  const out = []
  if (!fs.existsSync(base)) return out
  for (const u of fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    if (user && u.name !== String(user).toLowerCase()) continue
    for (const s of fs.readdirSync(path.join(base, u.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const dir = path.join(base, u.name, s.name)
      const meta = readMeta(dir) || {}
      const files = listFiles(dir)
      out.push({
        user: u.name, session: s.name, module: meta.module || safeLabel(meta.feature || s.name, 24),
        author: meta.author || u.name, contributors: meta.contributors || [],
        updatedAt: meta.updatedAt, cases: files.filter((f) => f.startsWith('cases/')).length,
        primitives: files.filter((f) => f.startsWith('primitives/')).map((f) => f.slice('primitives/'.length)),
        acceptance: (meta.acceptance || []).length, lastRun: meta.lastRun,
      })
    }
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function drop(cfg, user, session) {
  const dir = dirOf(user, session, cfg.__workspacesDir)
  if (!fs.existsSync(dir)) throw bad(`workspace not found: ${user}/${session}`, 404)
  fs.rmSync(dir, { recursive: true, force: true })
  return { dropped: true, user, session }
}

export function sweep(cfg, now = Date.now()) {
  const base = cfg.__workspacesDir
  const ttl = cfg.limits.workspaceTtlHours * 3600 * 1000
  const removed = []
  if (!fs.existsSync(base)) return removed
  for (const u of fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    for (const s of fs.readdirSync(path.join(base, u.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const dir = path.join(base, u.name, s.name)
      const meta = readMeta(dir)
      const at = Date.parse(meta?.updatedAt || '')
      if (Number.isFinite(at) && now - at > ttl) { fs.rmSync(dir, { recursive: true, force: true }); removed.push(`${u.name}/${s.name}`) }
    }
  }
  return removed
}
