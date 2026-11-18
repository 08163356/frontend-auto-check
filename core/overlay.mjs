/**
 * Workspace overlay: cases and custom primitives layered on top of the main suite.
 *
 * Layout of an overlay directory (workspace or saved contrib item):
 *   cases/<layer>/*.yaml   case files; same id replaces a mainline case, new id is added
 *   primitives/*.mjs       custom primitives (loaded per run, may shadow built-ins, warns)
 *   fixtures/**            referenced from cases via $overlay/fixtures/...
 *
 * Only overlays, never copies: mainline cases and primitives stay single-sourced.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseYaml } from './yaml.mjs'

export const ID_RE = /^[a-z0-9][a-z0-9._-]{1,79}$/i

function walkYaml(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walkYaml(full, out)
    else if (/\.ya?ml$/i.test(e.name)) out.push(full)
  }
  return out
}

export function readOverlayCases(dir) {
  const cases = [], errors = []
  for (const full of walkYaml(path.join(dir, 'cases'))) {
    const rel = 'overlay:' + path.relative(dir, full).replaceAll('\\', '/')
    try {
      const data = parseYaml(fs.readFileSync(full, 'utf8'))
      if (!data || typeof data !== 'object') throw new Error('not a YAML object')
      data.__overlay = true
      data.__file = rel
      cases.push({ rel, data })
    } catch (e) { errors.push(`${rel}: parse failed ${e.message}`) }
  }
  return { cases, errors }
}

export function mergeCases(main, overlay) {
  const byId = new Map(main.map((c) => [c.id, c]))
  const replaced = []
  for (const c of overlay) {
    if (byId.has(c.id)) replaced.push(c.id)
    byId.set(c.id, c)
  }
  return { cases: [...byId.values()], replaced }
}

/**
 * Dynamically import custom primitive modules.
 * Contract:
 *   export const meta = [{ id, desc, params, mutation }]
 *   export default function register(P, ctx, helpers) { P[id] = async (ctx, args) => ({ ok, ... }) }
 */
export async function loadOverlayPrimitives(dir) {
  const modules = [], metas = [], errors = []
  const pdir = path.join(dir, 'primitives')
  if (!fs.existsSync(pdir)) return { modules, metas, errors }
  for (const name of fs.readdirSync(pdir).filter((n) => n.endsWith('.mjs')).sort()) {
    const file = path.join(pdir, name)
    try {
      const mod = await import(pathToFileURL(file).href + '?t=' + fs.statSync(file).mtimeMs)
      const register = typeof mod.default === 'function' ? mod.default : typeof mod.register === 'function' ? mod.register : null
      if (!register) throw new Error('missing export default function register(P, ctx, helpers)')
      const meta = (Array.isArray(mod.meta) ? mod.meta : mod.meta ? [mod.meta] : []).filter((m) => m && m.id)
      if (!meta.length) throw new Error('missing export const meta = [{ id, ... }]')
      for (const m of meta) if (!ID_RE.test(m.id)) throw new Error(`invalid primitive id: ${m.id}`)
      modules.push({ file: 'primitives/' + name, meta, register })
      metas.push(...meta.map((m) => ({ ...m, __file: 'primitives/' + name })))
    } catch (e) { errors.push(`primitives/${name}: ${String(e?.message).split('\n')[0].slice(0, 200)}`) }
  }
  return { modules, metas, errors }
}

export function applyOverlayPrimitives(P, ctx, modules, helpers) {
  const warnings = []
  for (const m of modules) {
    const before = new Map(m.meta.map((x) => [x.id, P[x.id]]))
    try { m.register(P, ctx, helpers) }
    catch (e) { warnings.push(`${m.file}: register threw ${String(e.message).slice(0, 160)}`); continue }
    for (const x of m.meta) {
      const prev = before.get(x.id)
      if (prev && P[x.id] !== prev) warnings.push(`${m.file}: shadows main primitive ${x.id} (this run only)`)
      if (!P[x.id] || P[x.id] === prev) {
        if (!prev) P[x.id] = async () => ({ ok: false, reason: `primitive ${x.id} declared in meta but not implemented in ${m.file}` })
      }
    }
  }
  return warnings
}

/** Resolve $overlay/fixtures/x against one or several overlay dirs (first match wins). */
export function resolveOverlayRefs(value, dirs) {
  const list = Array.isArray(dirs) ? dirs : dirs ? [dirs] : []
  if (!list.length) return value
  if (typeof value === 'string') {
    if (!value.startsWith('$overlay/')) return value
    const rel = value.slice('$overlay/'.length)
    for (const d of list) {
      const p = path.join(d, rel)
      if (fs.existsSync(p)) return p
    }
    return path.join(list[0], rel)
  }
  if (Array.isArray(value)) return value.map((v) => resolveOverlayRefs(v, list))
  if (value && typeof value === 'object') {
    const o = {}
    for (const [k, v] of Object.entries(value)) o[k] = resolveOverlayRefs(v, list)
    return o
  }
  return value
}
