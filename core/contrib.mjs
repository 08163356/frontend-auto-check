/**
 * Passed cases are preserved for everyone.
 *
 * When a workspace run finishes, only its passed overlay cases are saved into
 * contrib/<user>/<session>/ together with the primitives / fixtures they use,
 * the acceptance criteria, and a deep link to the verifying report.
 *
 * The repository push is optional and fully configured: if git.remote is empty or
 * credentials are unavailable, the item is marked "pending" with a human-readable
 * reason and can be retried later. Nothing is ever claimed as pushed when it wasn't.
 *
 * A feature module joins the main suite only after a two-step confirmation:
 *   promote(...) without confirm → returns { needConfirm, question }
 *   promote(..., confirm:true)   → writes .promoted.json
 * The suite runner then loads promoted items as overlays; cases/ is never modified.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { safeLabel } from './labels.mjs'
import { caseUrl, reportUrl } from './labels.mjs'

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code })
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return dflt } }

export function dirOf(user, session, base) {
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(String(user || '')) || !/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(String(session || ''))) throw bad(`invalid user/session: ${user}/${session}`)
  return path.join(base, String(user).toLowerCase(), String(session).toLowerCase())
}

const promotionFile = (dir) => path.join(dir, '.promoted.json')
const readPromoted = (dir) => readJson(promotionFile(dir), { promoted: false })
const stateFile = (cfg) => path.join(cfg.__contribDir, '.push-state.json')

function listFiles(dir) {
  const out = []
  const walk = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full)
      else out.push(path.relative(dir, full).replaceAll('\\', '/'))
    }
  }
  walk(dir)
  return out.sort()
}

const yamlMeta = (text) => {
  const str = String(text || '')
  const one = (re) => (str.match(re) || [])[1]
  const covers = one(/^covers:\s*\[([^\]]*)\]/m)
  const inline = one(/^contributors:\s*\[([^\]]*)\]\s*$/m)
  return {
    module: (one(/^module:\s*(.+?)\s*$/m) || '').trim(),
    author: (one(/^author:\s*(.+?)\s*$/m) || '').trim(),
    contributors: inline ? inline.split(',').map((s) => s.trim()).filter(Boolean) : [],
    covers: covers ? covers.split(',').map((s) => s.trim()).filter(Boolean) : [],
  }
}

function overlayCases(wsDir) {
  const out = []
  if (!fs.existsSync(path.join(wsDir, 'cases'))) return out
  for (const rel of listFiles(path.join(wsDir, 'cases'))) {
    if (!/\.ya?ml$/i.test(rel)) continue
    const text = fs.readFileSync(path.join(wsDir, 'cases', rel), 'utf8')
    const m = text.match(/^id:\s*["']?([\w.-]+)["']?\s*$/m)
    if (m) out.push({ id: m[1], file: 'cases/' + rel, text, meta: yamlMeta(text) })
  }
  return out
}

const usedPrimitives = (text) => [...String(text).matchAll(/\buse:\s*["']?([\w.-]+)/g)].map((m) => m[1])
const usedFixtures = (text) => [...String(text).matchAll(/\$overlay\/(fixtures\/[^\s"'},\]]+)/g)].map((m) => m[1])

function primitiveFiles(wsDir) {
  if (!fs.existsSync(path.join(wsDir, 'primitives'))) return []
  return listFiles(path.join(wsDir, 'primitives')).filter((r) => /\.mjs$/.test(r)).map((r) => {
    const text = fs.readFileSync(path.join(wsDir, 'primitives', r), 'utf8')
    return { file: 'primitives/' + r, ids: [...text.matchAll(/\bid\s*:\s*['"]([\w.-]+)['"]/g)].map((m) => m[1]) }
  })
}

/** Only passed overlay cases count. A matrix case counts only if every instance passed. */
export function pickPassed(observations) {
  const by = new Map()
  for (const c of observations.cases || []) {
    if (!c.overlay) continue
    const id = c.baseId || c.id
    if (!by.has(id)) by.set(id, [])
    by.get(id).push(c.status)
  }
  const passed = [], notPassed = []
  for (const [id, sts] of by) {
    if (sts.every((s) => s === 'passed')) passed.push(id)
    else notPassed.push({ id, status: sts.find((s) => s !== 'passed') })
  }
  return { passed, notPassed }
}

function readme(meta) {
  const lines = [
    `# ${meta.feature || meta.module || meta.session}`,
    '',
    `Module: ${meta.module || meta.session}  Author: ${meta.author || meta.user}${meta.contributors?.length ? '  Editors: ' + meta.contributors.join(', ') : ''}`,
    `Written in a personal workspace and saved automatically after passing (last: ${meta.savedAt}).`,
    meta.promoted
      ? '**Confirmed into the main suite**: loaded as an overlay on suite runs; not copied into cases/.'
      : 'Not part of the main suite. After it passes, ask the user whether to add it, then call contrib_promote with confirm:true.',
    '',
    'Reuse: push files from this directory into your own workspace, or use contrib_get.',
    '',
    '## Cases', '', '| case | covers | last verification |', '|---|---|---|',
    ...Object.entries(meta.cases).map(([id, c]) => `| \`${id}\` | ${(c.covers || []).join(', ') || '-'} | [${c.verifiedRunId}](${c.url}) |`),
  ]
  if ((meta.acceptance || []).length) lines.push('', '## Acceptance criteria', '', ...meta.acceptance.map((a) => `- **${a.id}** ${a.desc}`))
  return lines.join('\n') + '\n'
}

/**
 * @param {object} p { cfg, resultsDir, runId, user, session, wsDir, push }
 */
export async function saveFromRun(p) {
  const { cfg, resultsDir, runId, user, session, wsDir } = p
  const base = cfg.__contribDir
  const obsFile = path.join(resultsDir, runId, 'observations.json')
  if (!fs.existsSync(obsFile)) return { saved: false, reason: `${runId} has no observations.json` }
  const obs = readJson(obsFile, {})
  const { passed, notPassed } = pickPassed(obs)
  if (!passed.length) return { saved: false, reason: `${runId} has no passed workspace cases`, notPassed }

  const wsMeta = readJson(path.join(wsDir, '.meta.json'), {})
  const keep = overlayCases(wsDir).filter((c) => passed.includes(c.id))
  if (!keep.length) return { saved: false, reason: 'passed cases were not found in the workspace' }

  const dir = dirOf(user, session, base)
  const prims = primitiveFiles(wsDir)
  const files = new Set()
  for (const c of keep) {
    files.add(c.file)
    const uses = usedPrimitives(c.text)
    for (const pr of prims) if (pr.ids.some((id) => uses.includes(id))) files.add(pr.file)
    for (const fx of usedFixtures(c.text)) if (fs.existsSync(path.join(wsDir, fx))) files.add(fx)
  }
  for (const rel of files) {
    const to = path.join(dir, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(wsDir, rel), to)
  }

  const prev = readJson(path.join(dir, 'meta.json'), null)
  const casePeople = [...new Set(keep.flatMap((c) => [c.meta.author, ...(c.meta.contributors || [])].filter(Boolean)))]
  const moduleName = safeLabel(wsMeta.module || prev?.module || wsMeta.feature || session, 24)
  const authorName = wsMeta.author || casePeople[0] || String(user).toLowerCase()
  const contributors = [...new Set([...(prev?.contributors || []), ...casePeople, ...(wsMeta.contributors || []), String(user).toLowerCase()])]
    .filter((x) => x && x !== authorName)
  const sameRun = prev?.runs?.[0]?.runId === runId
  const now = sameRun ? prev.runs[0].at : new Date().toISOString()
  const report = reportUrl(cfg.report.base, runId)

  const casesMeta = { ...(prev?.cases || {}) }
  for (const c of keep) {
    casesMeta[c.id] = {
      file: c.file, module: c.meta.module || moduleName, author: c.meta.author || authorName,
      contributors: c.meta.contributors || [], covers: c.meta.covers || [],
      verifiedRunId: runId, verifiedAt: now, url: caseUrl(cfg.report.base, runId, c.id),
    }
  }
  const promotion = readPromoted(dir)
  const meta = {
    user: String(user).toLowerCase(), session: String(session).toLowerCase(),
    module: moduleName, author: authorName, contributors,
    feature: wsMeta.feature || prev?.feature || '', acceptance: wsMeta.acceptance || prev?.acceptance || [],
    promoted: !!promotion.promoted || !!prev?.promoted,
    promotedAt: promotion.promotedAt || prev?.promotedAt, promotedBy: promotion.promotedBy || prev?.promotedBy,
    cases: casesMeta,
    files: listFiles(dir).filter((f) => !['meta.json', 'README.md', '.promoted.json', '.push-state.json'].includes(f)),
    firstSavedAt: prev?.firstSavedAt || now, savedAt: sameRun ? prev.savedAt : now,
    runs: [{ runId, report, passed, notPassed, at: now }, ...(prev?.runs || []).slice(sameRun ? 1 : 0)].slice(0, 20),
  }
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'README.md'), readme(meta), 'utf8')

  const entry = { user: meta.user, session: meta.session, runId, cases: passed, savedAt: now }
  markState(cfg, entry, { state: 'pending', reason: 'waiting for repository push' })
  const pushRes = p.push === false ? { state: 'pending', reason: 'push not requested' } : await enqueuePush(cfg, entry)
  return {
    saved: true, dir, cases: passed, notPassed, files: [...files], push: pushRes,
    next: pushRes.state === 'pushed'
      ? `Saved and pushed (${pushRes.commit}). Everyone can git pull to see it.`
      : `Saved locally, not pushed yet: ${pushRes.reason}. Retry with contrib_push once configured.`,
  }
}

// ------------------------------------------------------------------ list / get / promote

export function list(cfg, user) {
  const base = cfg.__contribDir
  const out = []
  if (!fs.existsSync(base)) return out
  const state = readJson(stateFile(cfg), {})
  for (const u of fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    if (user && u.name !== String(user).toLowerCase()) continue
    for (const s of fs.readdirSync(path.join(base, u.name), { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const dir = path.join(base, u.name, s.name)
      const meta = readJson(path.join(dir, 'meta.json'), null)
      if (!meta) continue
      const st = state[`${u.name}/${s.name}`]
      const promotion = readPromoted(dir)
      out.push({
        user: u.name, session: s.name,
        module: meta.module || safeLabel(meta.feature || s.name, 24),
        author: meta.author || u.name, contributors: meta.contributors || [], feature: meta.feature,
        cases: Object.keys(meta.cases || {}), caseCount: Object.keys(meta.cases || {}).length,
        savedAt: meta.savedAt, verifiedRunId: meta.runs?.[0]?.runId, lastReport: meta.runs?.[0]?.report,
        promoted: !!promotion.promoted || !!meta.promoted,
        promotedAt: promotion.promotedAt || meta.promotedAt, promotedBy: promotion.promotedBy || meta.promotedBy,
        push: st ? { state: st.state, reason: st.reason, commit: st.commit, at: st.at } : { state: 'unknown' },
      })
    }
  }
  return out.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)))
}

export function get(cfg, user, session) {
  const dir = dirOf(user, session, cfg.__contribDir)
  if (!fs.existsSync(path.join(dir, 'meta.json'))) throw bad(`no saved module ${user}/${session}`, 404)
  const meta = readJson(path.join(dir, 'meta.json'), {})
  const files = listFiles(dir).filter((f) => /^(cases|primitives|fixtures)\//.test(f)).map((f) => {
    const buf = fs.readFileSync(path.join(dir, f))
    return buf.includes(0) ? { path: f, base64: buf.toString('base64') } : { path: f, content: buf.toString('utf8') }
  })
  const promotion = readPromoted(dir)
  return {
    user: meta.user, session: meta.session, dir,
    module: meta.module || safeLabel(meta.feature || meta.session, 24),
    author: meta.author || meta.user, contributors: meta.contributors || [], feature: meta.feature,
    acceptance: meta.acceptance, cases: meta.cases, runs: meta.runs,
    promoted: !!promotion.promoted || !!meta.promoted,
    promotedAt: promotion.promotedAt || meta.promotedAt, promotedBy: promotion.promotedBy || meta.promotedBy,
    files, repoPath: `contrib/${meta.user}/${meta.session}/`,
  }
}

export function findModule(cfg, name) {
  const key = String(name || '').trim()
  if (!key) return null
  const hit = list(cfg).find((x) => [x.module, x.feature, x.session, `${x.user}/${x.session}`].filter(Boolean).some((v) => v === key))
  if (!hit) return null
  const dir = dirOf(hit.user, hit.session, cfg.__contribDir)
  return { ...hit, dir, caseIds: hit.cases, meta: readJson(path.join(dir, 'meta.json'), {}) }
}

export function promotedDirs(cfg) {
  return list(cfg).filter((x) => x.promoted).map((x) => dirOf(x.user, x.session, cfg.__contribDir))
}

/** Two-step confirmation. Calling without confirm only returns the question. */
export async function promote(p) {
  const { cfg, user, session } = p
  const dir = dirOf(user, session, cfg.__contribDir)
  const metaFile = path.join(dir, 'meta.json')
  const meta = readJson(metaFile, null)
  if (!meta) throw bad(`no saved module ${user}/${session}`, 404)
  const moduleName = meta.module || safeLabel(meta.feature || session, 24)
  if (p.confirm !== true && String(p.confirm || '').toLowerCase() !== 'yes') {
    return {
      promoted: false, needConfirm: true,
      question: `Module "${moduleName}" has ${Object.keys(meta.cases || {}).length} passed case(s). Confirm adding them to the main suite? Suite runs will then execute these cases too.`,
      next: 'Ask the user this question verbatim. Only after explicit approval call contrib_promote again with confirm:true.',
    }
  }
  const at = new Date().toISOString()
  const promotion = { promoted: true, module: moduleName, at, by: String(p.by || '').trim(), user: meta.user, session: meta.session }
  fs.writeFileSync(promotionFile(dir), JSON.stringify(promotion, null, 2) + '\n', 'utf8')
  meta.promoted = true; meta.promotedAt = at; meta.promotedBy = promotion.by; meta.module = moduleName
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'README.md'), readme(meta), 'utf8')
  const entry = { user: meta.user, session: meta.session, runId: meta.runs?.[0]?.runId || '', cases: Object.keys(meta.cases || {}), savedAt: meta.savedAt }
  let pushRes = { state: 'pending', reason: 'push not requested' }
  if (p.push !== false) {
    markState(cfg, entry, { state: 'pending', reason: 'waiting for repository push (promoted)' })
    pushRes = await enqueuePush(cfg, entry)
  }
  return {
    promoted: true, module: moduleName, cases: entry.cases, push: pushRes,
    next: pushRes.state === 'pushed'
      ? `Added to the main suite and pushed. run_go({module:"${cfg.project.suiteName}"}) now includes them.`
      : `Added to the main suite, not pushed yet: ${pushRes.reason}. run_go({module:"${cfg.project.suiteName}"}) includes them locally.`,
  }
}

// ------------------------------------------------------------------ optional git push

function markState(cfg, entry, patch) {
  const f = stateFile(cfg)
  const s = readJson(f, {})
  const key = `${entry.user}/${entry.session}`
  s[key] = { ...(s[key] || {}), ...entry, ...patch, at: new Date().toISOString() }
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(s, null, 2) + '\n', 'utf8')
  return s[key]
}

export function status(cfg) {
  const s = readJson(stateFile(cfg), {})
  const items = Object.entries(s).map(([k, v]) => ({ key: k, state: v.state, reason: v.reason, commit: v.commit, at: v.at, runId: v.runId }))
  return {
    remoteConfigured: !!cfg.git.remote,
    pushed: items.filter((i) => i.state === 'pushed').length,
    pending: items.filter((i) => i.state !== 'pushed').length,
    items: items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30),
  }
}

export function git(args, { cwd, timeoutMs = 120000, env = process.env } = {}) {
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'safe.directory=*', ...args], {
      cwd, windowsHide: true,
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    const timer = setTimeout(() => { try { child.kill() } catch {} ; resolve({ code: -1, out: out + '\ntimeout' }) }, timeoutMs)
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.trim() }) })
  })
}

function explain(out) {
  const s = String(out || '')
  if (/Permission denied|access rights|could not read Username|Authentication failed|403/i.test(s)) return 'no push credentials configured for the remote'
  if (/Could not resolve host|timed out|Connection refused|unable to access/i.test(s)) return 'remote unreachable: ' + s.split('\n').slice(-1)[0].slice(0, 160)
  if (/not recognized|ENOENT|spawn git/i.test(s)) return 'git executable not found'
  if (/rejected|non-fast-forward|conflict/i.test(s)) return 'push rejected (remote has newer commits), retry later'
  return s.split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 240)
}

let chain = Promise.resolve()
function enqueuePush(cfg, entry) {
  const p = chain.then(() => pushOne(cfg, entry))
  chain = p.catch(() => {})
  return p
}

async function ensureClone(cfg) {
  if (!cfg.git.remote) return { ok: false, reason: 'git.remote is not configured' }
  const dir = cfg.git.cloneDir || path.join(cfg.__runtimeRoot, 'repo-clone')
  if (fs.existsSync(path.join(dir, '.git'))) return { ok: true, dir }
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  const r = await git(['clone', '--depth', '20', '--branch', cfg.git.branch, cfg.git.remote, dir], { timeoutMs: 300000 })
  return r.code === 0 ? { ok: true, dir } : { ok: false, reason: explain(r.out) }
}

async function pushOne(cfg, entry) {
  const src = dirOf(entry.user, entry.session, cfg.__contribDir)
  if (!fs.existsSync(src)) return markState(cfg, entry, { state: 'failed', reason: 'local saved directory is gone' })
  const c = await ensureClone(cfg)
  if (!c.ok) return markState(cfg, entry, { state: 'pending', reason: c.reason })
  const rel = `contrib/${entry.user}/${entry.session}`
  for (let attempt = 1; attempt <= 3; attempt++) {
    const pull = await git(['pull', '--rebase', '--autostash', 'origin', cfg.git.branch], { cwd: c.dir })
    if (pull.code !== 0) {
      await git(['rebase', '--abort'], { cwd: c.dir })
      if (attempt === 3) return markState(cfg, entry, { state: 'pending', reason: explain(pull.out) })
      continue
    }
    const dst = path.join(c.dir, rel)
    fs.rmSync(dst, { recursive: true, force: true })
    fs.mkdirSync(dst, { recursive: true })
    fs.cpSync(src, dst, { recursive: true })
    await git(['add', '--', rel], { cwd: c.dir })
    const diff = await git(['diff', '--cached', '--quiet', '--', rel], { cwd: c.dir })
    if (diff.code === 0) {
      const head = await git(['rev-parse', '--short', 'HEAD'], { cwd: c.dir })
      return markState(cfg, entry, { state: 'pushed', reason: 'content already in repository', commit: head.out })
    }
    const msg = `contrib: ${entry.user}/${entry.session} passed ${entry.cases.length} case(s), run ${entry.runId}\n\nAuto-saved from a workspace run; not part of the main suite by default.`
    const commit = await git(['-c', `user.name=${cfg.git.authorName}`, '-c', `user.email=${cfg.git.authorEmail}`, 'commit', '-q', '-m', msg, '--', rel], { cwd: c.dir })
    if (commit.code !== 0) return markState(cfg, entry, { state: 'pending', reason: 'commit failed: ' + explain(commit.out) })
    const push = await git(['push', 'origin', `HEAD:${cfg.git.branch}`], { cwd: c.dir, timeoutMs: 180000 })
    if (push.code === 0) {
      const head = await git(['rev-parse', '--short', 'HEAD'], { cwd: c.dir })
      return markState(cfg, entry, { state: 'pushed', reason: '', commit: head.out })
    }
    await git(['reset', '--soft', 'HEAD~1'], { cwd: c.dir })
    await git(['reset', '-q', '--', rel], { cwd: c.dir })
    if (attempt === 3 || !/rejected|non-fast-forward|fetch first/i.test(push.out)) return markState(cfg, entry, { state: 'pending', reason: explain(push.out) })
  }
  return markState(cfg, entry, { state: 'pending', reason: 'still failing after 3 attempts' })
}

export async function pushPending(cfg) {
  const s = readJson(stateFile(cfg), {})
  const todo = Object.values(s).filter((v) => v.state !== 'pushed')
  const results = []
  for (const e of todo) results.push({ key: `${e.user}/${e.session}`, ...(await enqueuePush(cfg, { user: e.user, session: e.session, runId: e.runId, cases: e.cases || [], savedAt: e.savedAt })) })
  return { retried: results.length, results, status: status(cfg) }
}
