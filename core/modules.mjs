/**
 * Module registry, authorship and boundary policy.
 *
 * Two disjoint groups, deliberately not mixed:
 *   1. The main regression suite (config.project.suiteName) — cases/<layer>/*.yaml.
 *      "Run the suite" means only this. Its submodules can be run individually.
 *   2. Feature modules — cases written by team members in a personal workspace,
 *      saved to contrib/<user>/<session>/ after they pass. Independent by default.
 *      A feature module joins the suite ONLY after an explicit user confirmation
 *      (two-step promote). It is then loaded as an overlay, never copied into cases/.
 *
 * Which submodule a case belongs to is decided by config-driven rules
 * (project.moduleRules), not by hardcoded business names.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseYaml } from './yaml.mjs'
import { moduleOf, safeLabel } from './labels.mjs'

export function walkYaml(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walkYaml(full, out)
    else if (/\.ya?ml$/i.test(e.name)) out.push(full)
  }
  return out
}

/** Read main-suite case summaries. */
export function readSuiteCases(cfg) {
  const dir = cfg.__casesDir || path.join(cfg.__root, cfg.cases.root)
  const rules = cfg.project.moduleRules || []
  const out = []
  for (const f of walkYaml(dir)) {
    try {
      const c = parseYaml(fs.readFileSync(f, 'utf8'))
      if (!c || !c.id) continue
      c.__file = path.relative(cfg.__root, f).replaceAll('\\', '/')
      out.push({
        id: c.id, title: c.title, layer: c.layer, priority: c.priority,
        writes: !!c.writes, automation: c.automation || 'auto',
        module: moduleOf(c, rules), author: c.author || '',
        contributors: Array.isArray(c.contributors) ? c.contributors : [],
        covers: Array.isArray(c.covers) ? c.covers : [],
        file: c.__file,
      })
    } catch {}
  }
  return out
}

/**
 * @param {object} cfg            loaded config
 * @param {Array}  contribItems   contrib.list() output
 * @param {string} module         optional filter
 * @param {string} author         optional filter (matches author or contributors)
 */
export function listModules({ cfg, contribItems = [], module = '', author = '' } = {}) {
  const suiteName = cfg.project.suiteName || '冒烟测试'
  const allCases = readSuiteCases(cfg)
  const matchesAuthor = (a, cs = []) => !author || a === author || (Array.isArray(cs) && cs.includes(author))
  const filtered = allCases.filter((c) => matchesAuthor(c.author, c.contributors))
  const subMap = new Map()
  for (const c of filtered) {
    if (!subMap.has(c.module)) subMap.set(c.module, [])
    subMap.get(c.module).push(c)
  }
  const submodules = [...subMap.entries()]
    .filter(([name]) => !module || module === suiteName || module === name)
    .map(([name, cs]) => ({
      name, kind: 'suite-submodule', parent: suiteName,
      caseCount: cs.length, caseIds: cs.map((c) => c.id),
      authors: [...new Set(cs.flatMap((c) => [c.author, ...(c.contributors || [])]).filter(Boolean))].sort(),
      run: { module: name },
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  const suite = (!module || module === suiteName || submodules.some((s) => s.name === module))
    ? {
        name: suiteName, kind: 'suite',
        description: 'main regression suite: cases/ layers L0/L1/L2; feature modules are not mixed in by default',
        caseCount: filtered.length,
        authors: [...new Set(filtered.flatMap((c) => [c.author, ...(c.contributors || [])]).filter(Boolean))].sort(),
        submodules, run: { module: suiteName },
      }
    : null

  const functionalModules = contribItems
    .map((x) => {
      const authors = [...new Set([x.author || x.user, ...(x.contributors || [])].filter(Boolean))].sort()
      return {
        name: x.module || x.feature || x.session, kind: 'functional',
        user: x.user, session: x.session, feature: x.feature,
        author: x.author || x.user, authors,
        caseCount: (x.cases || []).length, caseIds: x.cases || [],
        savedAt: x.savedAt, lastReport: x.lastReport, verifiedRunId: x.verifiedRunId,
        push: x.push, promoted: !!x.promoted,
        run: { module: x.module || x.feature || x.session, user: x.user, session: x.session },
      }
    })
    .filter((x) => matchesAuthor(x.author, x.authors))
    .filter((x) => !module || module === suiteName || module === x.name)
    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')))

  const modules = [
    ...(suite ? [{ name: suiteName, kind: 'suite', caseCount: suite.caseCount, authors: suite.authors, run: { module: suiteName } }] : []),
    ...submodules.map((s) => ({ name: s.name, kind: s.kind, parent: suiteName, caseCount: s.caseCount, authors: s.authors, run: s.run })),
    ...functionalModules.map((x) => ({ name: x.name, kind: x.kind, author: x.author, authors: x.authors, caseCount: x.caseCount, promoted: x.promoted, run: x.run })),
  ]
  return {
    query: { module: module || '', author: author || '' },
    suite, functionalModules, modules,
    boundaryPolicy: cfg.project.boundaryPolicy ||
      'Every new case must declare module, author and covers. Cover boundary conditions: empty input, special/very long text, empty-result state, selection limits, permission differences, last page, and negative paths. Write-operation boundaries must be deferred (automation: hold) until a human approves.',
    next: module === suiteName || !module
      ? `run_go({module:"${suiteName}"}) runs the main suite; run_go({module:"<submodule>"}) runs one submodule; run_go({module:"<feature module>"}) runs one saved feature module.`
      : `run_go({module:"${module}"}) runs this module.`,
  }
}
