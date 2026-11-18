/**
 * Run naming, module labels and product-data anchors.
 *
 * Report run id = <module>-YYYYMMDD-HHMM (local time), e.g. checkout-20261117-0936.
 * Chinese labels are allowed and URL-encoded by every URL builder.
 * Data written into the system under test (cell values, commit remarks, ...) must use
 * a separate pure-ASCII anchor, otherwise a Chinese run name pollutes business data.
 */
import fs from 'node:fs'
import path from 'node:path'

const pad = (n) => String(n).padStart(2, '0')

export function safeLabel(s, max = 24) {
  return (
    String(s || '')
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, max) || 'unnamed'
  )
}

export function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

export function anchorStamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

/**
 * How a run is named.
 *   featureModule  an independent feature module authored by a team member
 *   subModule      a submodule of the main regression suite
 *   else           the main suite itself (full / readonly / selected cases)
 */
export function runLabel({ featureModule, subModule, suiteName = '冒烟测试', only, layer } = {}) {
  if (featureModule) return safeLabel(featureModule)
  if (subModule) return safeLabel(subModule, 16)
  if (only) return `${safeLabel(suiteName, 16)}-selected`
  return /L2/i.test(String(layer || '')) ? `${safeLabel(suiteName, 16)}-full` : `${safeLabel(suiteName, 16)}-readonly`
}

/** Append the local-time stamp; if that directory already exists, add -2, -3 ... */
export function runIdFor(label, resultsDir, d = new Date()) {
  const base = `${label}-${stamp(d)}`
  let id = base
  for (let i = 2; resultsDir && fs.existsSync(path.join(resultsDir, id)); i++) id = `${base}-${i}`
  return id
}

/** Accept both legacy ASCII ids and new Chinese module ids; reject traversal. */
export function isRunId(id) {
  const s = String(id || '')
  if (!s || s.includes('..') || s.includes('/') || s.includes('\\')) return false
  if (/^(?:[A-Za-z][A-Za-z0-9]{0,12}-)?\d{8}T\d{6}Z$/.test(s)) return true
  return /^[\w\u4e00-\u9fa5-]+-\d{8}-\d{4}(?:-\d+)?$/.test(s)
}

export const runPath = (runId) => encodeURIComponent(runId)
export const reportUrl = (base, runId) => `${String(base).replace(/\/$/, '')}/${encodeURIComponent(runId)}/report.html`
export const caseUrl = (base, runId, caseId) => `${reportUrl(base, runId)}#case-${encodeURIComponent(caseId)}`

/** Module of a case: explicit `module` field wins, else title prefix, else file-name rules. */
export function moduleOf(c, rules = []) {
  if (c && c.module) return String(c.module).trim()
  for (const r of rules) {
    try {
      if (r.match && new RegExp(r.match, 'i').test(`${c?.id || ''} ${c?.__file || ''} ${c?.flow || ''}`)) return r.module
    } catch {}
  }
  const t = String((c && c.title) || '')
  const i = t.search(/[：:]/)
  return i > 0 ? t.slice(0, i).trim() : '其他'
}

export function authorOf(c) { return String(c?.author || '').trim() }
export function contributorsOf(c) { return Array.isArray(c?.contributors) ? c.contributors.map(String) : [] }
