/**
 * Generic case runner. It knows nothing about any particular web application.
 * All interaction capability comes from an adapter:
 *
 *   adapter = {
 *     id,
 *     async open(ctx) {},                       // optional: create a browser/session
 *     async close(ctx) {},                      // optional
 *     primitives: { [name]: async (ctx, args) => ({ ok, message, ...fields }) },
 *     assertions: { [name]: async (ctx, args, state) => ({ pass, evidence, desc }) },
 *     async evaluateCase(caseObj, ctx) {}        // optional full override
 *   }
 *
 * A case is a YAML object:
 *   id, title, layer, priority, automation, writes, module, author, contributors,
 *   covers, dependsOn, steps: [{id, use, with}], assert: [{type, ...}], matrix
 *
 * The runner writes progress.log, observations.json and report.html into
 * <resultsDir>/<runId>/. It never writes business data unless a primitive does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseYaml } from './yaml.mjs'
import { readOverlayCases, mergeCases, loadOverlayPrimitives, applyOverlayPrimitives, resolveOverlayRefs } from './overlay.mjs'
import { moduleOf } from './labels.mjs'
import { renderReport } from './render-report.mjs'

function walkYaml(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walkYaml(full, out)
    else if (/\.ya?ml$/i.test(e.name)) out.push(full)
  }
  return out
}

export function loadCases(cfg) {
  const out = []
  for (const f of walkYaml(cfg.__casesDir)) {
    try {
      const c = parseYaml(fs.readFileSync(f, 'utf8'))
      if (!c || !c.id) continue
      c.__file = path.relative(cfg.__root, f).replaceAll('\\', '/')
      out.push(c)
    } catch {}
  }
  return out.sort((a, b) => String(a.layer + a.__file).localeCompare(String(b.layer + b.__file)))
}

export function expand(c) {
  if (!c.matrix) return [{ ...c, __matrix: {} }]
  const key = Object.keys(c.matrix)[0]
  return (c.matrix[key] || []).map((raw) => ({
    ...c, id: `${c.id}--${String(raw).replace(/[^\w\u4e00-\u9fa5]+/g, '-')}`,
    __matrix: { [key]: raw }, __baseId: c.id,
  }))
}

function substitute(obj, m) {
  if (typeof obj === 'string') {
    let s = obj
    for (const k of Object.keys(m).sort((a, b) => b.length - a.length)) s = s.replaceAll(`$matrix.${k}`, m[k])
    return s
  }
  if (Array.isArray(obj)) return obj.map((x) => substitute(x, m))
  if (obj && typeof obj === 'object') { const o = {}; for (const [k, v] of Object.entries(obj)) o[k] = substitute(v, m); return o }
  return obj
}

function resolveValue(v, ctx) {
  if (typeof v !== 'string' || !v.includes('$')) return v
  if (v.startsWith('$runId')) return ctx.runId
  if (v.startsWith('$anchorId')) return ctx.anchorId
  if (v.startsWith('$steps.')) {
    const [step, ...rest] = v.slice('$steps.'.length).split('.')
    let cur = ctx.stepResults[step]
    for (const k of rest) cur = cur == null ? undefined : cur[k]
    return cur
  }
  if (v.startsWith('$config.')) {
    let cur = ctx.config
    for (const k of v.slice('$config.'.length).split('.')) cur = cur == null ? undefined : cur[k]
    return cur
  }
  return v
}

function deepResolve(v, ctx) {
  if (typeof v === 'string') return resolveValue(v, ctx)
  if (Array.isArray(v)) return v.map((x) => deepResolve(x, ctx))
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = deepResolve(x, ctx); return o }
  return v
}

/**
 * @param {object} p { cfg, adapter, runId, anchorId, params }
 *   params: { user, layer, only, module, subModule, featureModule, session, overlays,
 *             includeHold, allowMutation, runLabel }
 */
export async function executeRun(p) {
  const { cfg, adapter, runId, anchorId } = p
  const params = p.params || {}
  const layers = String(params.layer || cfg.target.layerDefault || 'L0,L1').split(',').map((s) => s.trim()).filter(Boolean)
  const outDir = path.join(cfg.__resultsDir, runId)
  const screenshots = path.join(outDir, 'screenshots')
  fs.mkdirSync(screenshots, { recursive: true })
  const progressFile = path.join(outDir, 'progress.log')
  const logLine = (s) => fs.appendFileSync(progressFile, s + '\n')

  const rules = cfg.project.moduleRules || []
  const overlayDirs = params.overlays || []
  const overlay = { dirs: overlayDirs, cases: [], replaced: [], primitives: [], errors: [], warnings: [] }

  let allCases = loadCases(cfg).filter((c) => layers.includes(c.layer))
  const customModules = []
  for (const ovDir of overlayDirs) {
    if (!fs.existsSync(ovDir)) { overlay.errors.push(`overlay missing: ${path.basename(ovDir)}`); continue }
    const oc = readOverlayCases(ovDir)
    overlay.errors.push(...oc.errors)
    const merged = mergeCases(allCases, oc.cases.map((x) => x.data).filter((c) => layers.includes(c.layer)))
    allCases = merged.cases
    overlay.cases.push(...oc.cases.map((x) => x.data.id))
    overlay.replaced.push(...merged.replaced)
    const op = await loadOverlayPrimitives(ovDir)
    customModules.push(...op.modules)
    overlay.primitives.push(...op.metas.map((m) => m.id))
    overlay.errors.push(...op.errors)
  }

  // module filter (config-driven classification), with automatic upstream dependencies
  let only = (params.only || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (params.subModule) {
    const wanted = [...new Set(allCases.filter((c) => moduleOf(c, rules) === params.subModule).map((c) => c.id))]
    if (!wanted.length) throw new Error(`module "${params.subModule}" has no cases`)
    only = only.length ? only.filter((id) => wanted.some((w) => id === w || id.startsWith(w + '--'))) : wanted
  }
  const isHeld = (c) => c.automation === 'hold' && !params.includeHold && !only.some((id) => id === c.id || id.startsWith(c.id + '--'))
  const deferred = only.length ? [] : allCases.filter(isHeld).flatMap(expand).map((c) => ({
    id: c.id, baseId: c.__baseId || c.id, title: c.title, layer: c.layer,
    covers: c.covers || [], reason: c.holdReason || 'no holdReason given',
  }))
  let cases = allCases.filter((c) => !isHeld(c)).flatMap(expand)
  if (only.length) {
    const want = new Set(only)
    for (let changed = true; changed;) {
      changed = false
      for (const c of cases) {
        if (!(want.has(c.id) || want.has(c.__baseId || c.id))) continue
        for (const d of c.dependsOn || []) {
          if (!want.has(d) && cases.some((x) => (x.__baseId || x.id) === d)) { want.add(d); changed = true }
        }
      }
    }
    cases = cases.filter((c) => want.has(c.id) || want.has(c.__baseId || c.id))
  }
  // stable topological order for dependsOn
  cases = (() => {
    const out = [], done = new Set()
    for (let guard = 0; guard < cases.length + 2 && out.length < cases.length; guard++) {
      let moved = false
      for (const c of cases) {
        const id = c.__baseId || c.id
        if (done.has(id)) continue
        if ((c.dependsOn || []).every((d) => done.has(d) || !cases.some((x) => (x.__baseId || x.id) === d))) { out.push(c); done.add(id); moved = true }
      }
      if (!moved) { for (const c of cases) if (!done.has(c.__baseId || c.id)) { out.push(c); done.add(c.__baseId || c.id) }; break }
    }
    return out
  })()

  logLine(`PLAN ${cases.length} 条`)

  // Per-run primitive registry: adapter built-ins first, overlay modules may shadow.
  const makeP = (ctx) => {
    const P = { ...(adapter.primitives || {}) }
    if (customModules.length) for (const w of applyOverlayPrimitives(P, ctx, customModules, {})) overlay.warnings.push(w)
    return P
  }
  const observations = []
  const startedAt = new Date().toISOString()
  let finished = false

  const openCtx = async (c) => ({
    config: cfg, runId, anchorId, user: params.user || 'anonymous',
    layer: c.layer, caseId: c.id, outDir, screenshots,
    stepResults: {}, matrix: c.__matrix || {},
    target: cfg.target, identity: cfg.identity,
  })

  try {
    if (adapter.open) await adapter.open({ config: cfg, runId, anchorId })
    for (const c of cases) {
      logLine(`START ${c.id}`)
      const ctx = await openCtx(c)
      const P = makeP(ctx)
      const item = {
        id: c.id, baseId: c.__baseId || c.id,
        title: (c.__overlay ? '[workspace] ' : '') + substitute(c.title || '', c.__matrix || {}),
        layer: c.layer, priority: c.priority, writes: !!c.writes,
        covers: c.covers || [], module: moduleOf(c, rules), author: c.author || '',
        contributors: c.contributors || [], overlay: !!c.__overlay,
        status: '', notes: '', evidence: [], assertResults: [],
        finalUrl: cfg.target.baseUrl,
        steps: (c.steps || []).map((s) => `${s.id}: ${s.use}`),
        expect: (c.assert || []).map((a) => a.desc || a.type),
        preconditions: [], forbidden: [],
      }
      const t0 = Date.now()
      let stepsOk = true
      const allSteps = [...(c.fixture?.setup || []), ...(c.steps || []), ...(c.fixture?.teardown || [])]
      for (const s of allSteps) {
        const fn = P[s.use]
        if (!fn) { stepsOk = false; item.notes = `primitive not registered: ${s.use}`; break }
        const args = deepResolve(resolveOverlayRefs(substitute(s.with || {}, c.__matrix || {}), overlayDirs), ctx)
        ctx.stepResults[s.id] = ctx.stepResults[s.id] || {}
        try {
          const r = await fn(ctx, args)
          ctx.stepResults[s.id] = { ...(r || {}), stepId: s.id }
          if (r && r.ok === false) { stepsOk = false; item.notes = String(r.reason || r.message || `step ${s.id} failed`); break }
        } catch (e) {
          stepsOk = false
          item.notes = `step ${s.id} threw: ${e.message}`
          break
        }
      }
      if (stepsOk) {
        const A = adapter.assertions || {}
        for (const a of c.assert || []) {
          const fn = A[a.type]
          if (!fn) { item.assertResults.push({ type: a.type, desc: a.desc || a.type, pass: false, evidence: `assertion not registered: ${a.type}` }); continue }
          const args = deepResolve(substitute(a, c.__matrix || {}), ctx)
          let r
          try { r = await fn(ctx, args, { stepResults: ctx.stepResults, item }) }
          catch (e) { r = { pass: false, evidence: `assertion threw: ${e.message}` } }
          const pass = !!r?.pass
          item.assertResults.push({ type: a.type, desc: a.desc || a.type, pass, evidence: String(r?.evidence ?? '') })
          if (pass) item.evidence.push(String(r?.evidence || a.desc || a.type))
        }
        const failed = item.assertResults.some((x) => !x.pass)
        item.status = failed ? 'failed' : 'passed'
        if (failed) item.notes = item.assertResults.filter((x) => !x.pass).map((x) => `${x.desc}: ${x.evidence}`).join('; ')
      } else {
        item.status = 'agent_failed'
      }
      item.durationMs = Date.now() - t0
      observations.push(item)
      logLine(`  ${item.status.padEnd(15)} ${c.id}`)
    }
    finished = true
  } finally {
    if (adapter.close) { try { await adapter.close({ config: cfg, runId }) } catch {} }
  }

  const counts = { passed: 0, failed: 0, blocked: 0, agent_failed: 0, blocked_upstream: 0 }
  for (const o of observations) if (counts[o.status] !== undefined) counts[o.status]++
  const verdict = counts.failed ? '冒烟不通过' : (counts.blocked || counts.agent_failed || counts.blocked_upstream) ? '冒烟无效' : '冒烟通过'
  const result = {
    runId, anchorId, startedAt, finishedAt: new Date().toISOString(),
    user: params.user || 'anonymous', branch: cfg.target.branch, layers,
    allowMutation: !!params.allowMutation, baseUrl: cfg.target.baseUrl,
    verdict, counts, cases: observations, deferred,
    overlay: overlayDirs.length ? overlay : undefined,
    module: params.module || '', subModule: params.subModule || '', featureModule: params.featureModule || '',
    runLabel: params.runLabel || '', overlays: overlayDirs,
  }
  fs.writeFileSync(path.join(outDir, 'observations.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(outDir, 'run-meta.json'), JSON.stringify({
    runId, anchorId, label: params.runLabel || '', kind: params.kind || 'run',
    module: params.module || '', subModule: params.subModule || '', featureModule: params.featureModule || '',
    session: params.session || '', user: params.user || '', layer: layers.join(','),
    only: (params.only || ''), overlays: overlayDirs, startedAt,
  }, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(outDir, 'report.html'), renderReport(result, cfg), 'utf8')
  return result
}
