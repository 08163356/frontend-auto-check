/**
 * Execution agent: the single control surface for runs, workspaces and reports.
 *
 * Same code powers two modes:
 *   local  — MCP / CLI call handle() in-process. No server, no separate machine needed.
 *   remote — bin/serve.mjs wraps handle() in an HTTP server on a dedicated runner host.
 *
 * Invariants:
 *   - one run OR one probe at a time (no queueing); busy callers get an ETA
 *   - main suite and feature modules are kept separate
 *   - a feature module joins the suite only after two-step promote confirmation
 */
import fs from 'node:fs'
import path from 'node:path'
import { runLabel, runIdFor, anchorStamp, reportUrl } from './labels.mjs'
import { estimateBusy, classify, parseProgress } from './busy.mjs'
import { computeAcceptance } from './acceptance.mjs'
import { summarize } from './summary.mjs'
import { listModules } from './modules.mjs'
import { executeRun } from './runner.mjs'
import * as workspace from './workspace.mjs'
import * as contrib from './contrib.mjs'
import { publicConfig, ensureDirs } from './config.mjs'

const err = (msg, code = 400) => Object.assign(new Error(msg), { code })

export function createAgent({ cfg, adapter, version = '0.1.0' }) {
  ensureDirs(cfg)
  const resultsDir = cfg.__resultsDir
  let current = null              // { runId, startedAt, params }
  const probeJobs = new Map()
  let historyCache = { at: 0, rows: [] }

  const busyInfo = () => {
    const probing = [...probeJobs.values()].find((j) => !j.finished)
    if (probing) return estimateBusy({ holder: { kind: 'probe', user: probing.user, script: probing.script, probeId: probing.id, startedAt: probing.startedAt }, fallback: cfg.busy })
    if (!current) return null
    const pf = path.join(resultsDir, current.runId, 'progress.log')
    const progress = fs.existsSync(pf) ? parseProgress(fs.readFileSync(pf, 'utf8')) : null
    return estimateBusy({
      holder: { kind: 'run', user: current.params.user, runId: current.runId, startedAt: current.startedAt, params: current.params },
      progress, history: runHistory(), now: new Date(), fallback: cfg.busy,
    })
  }

  function runHistory() {
    if (Date.now() - historyCache.at < 60000) return historyCache.rows
    const rows = []
    if (fs.existsSync(resultsDir)) {
      for (const e of fs.readdirSync(resultsDir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        const obs = path.join(resultsDir, e.name, 'observations.json')
        if (!fs.existsSync(obs)) continue
        try {
          const o = JSON.parse(fs.readFileSync(obs, 'utf8'))
          const durationMs = Date.parse(o.finishedAt) - Date.parse(o.startedAt)
          if (!(durationMs > 0)) continue
          const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(resultsDir, e.name, 'run-meta.json'), 'utf8')) } catch { return {} } })()
          const params = { layer: (o.layers || []).join(','), session: meta.session, featureModule: meta.featureModule, subModule: meta.subModule, module: meta.module, only: meta.only }
          rows.push({ runId: e.name, kind: classify(params), total: (o.cases || []).length, durationMs })
        } catch {}
      }
    }
    historyCache = { at: Date.now(), rows }
    return rows
  }

  function listRuns(limit = 10) {
    if (!fs.existsSync(resultsDir)) return []
    return fs.readdirSync(resultsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => {
        const dir = path.join(resultsDir, e.name)
        const obs = path.join(dir, 'observations.json')
        const row = { runId: e.name, mtime: fs.statSync(dir).mtimeMs, complete: fs.existsSync(obs) }
        if (row.complete) { try { const o = JSON.parse(fs.readFileSync(obs, 'utf8')); row.verdict = o.verdict; row.counts = o.counts; row.runLabel = o.runLabel } catch {} }
        row.report = reportUrl(cfg.report.base, e.name)
        return row
      })
      .sort((a, b) => b.mtime - a.mtime).slice(0, limit)
      .map(({ mtime, ...r }) => r)
  }

  function readObs(runId) {
    const f = path.join(resultsDir, runId, 'observations.json')
    if (!fs.existsSync(f)) throw err(`no observations for ${runId}`, 404)
    return JSON.parse(fs.readFileSync(f, 'utf8'))
  }

  async function startRun(p) {
    const user = String(p.user || '').trim()
    if (!user) throw err('user is required (ask the human, do not invent one)')
    if (probeJobs.size && [...probeJobs.values()].some((j) => !j.finished)) throw Object.assign(new Error('a probe is running'), { code: 409, busy: busyInfo() })
    if (current) throw Object.assign(new Error('a run is already in progress'), { code: 409, busy: busyInfo() })

    const suiteName = cfg.project.suiteName || '冒烟测试'
    const reqModule = String(p.module || '').trim()
    const requestedSub = String(p.subModule || '').trim()
    let wsRun = null, functionalRun = null
    let module = reqModule || suiteName, subModule = requestedSub, featureModule = ''
    let overlays = [], runOnly = p.only ? String(p.only) : '', kind = 'suite'

    if (p.session) {
      const w = workspace.get(cfg, user, p.session)
      overlays = [w.dir]
      featureModule = w.meta?.module || w.meta?.feature || p.session
      module = featureModule
      kind = 'workspace'
      wsRun = { dir: w.dir, user, session: String(p.session).toLowerCase() }
      if (!p.all && !runOnly) {
        const ids = fs.existsSync(path.join(w.dir, 'cases'))
          ? (await import('./overlay.mjs')).readOverlayCases(w.dir).cases.map((x) => x.data.id)
          : []
        if (!ids.length) throw err(`workspace ${user}/${p.session} has no cases`)
        runOnly = ids.join(',')
      }
    } else if (reqModule && reqModule !== suiteName) {
      const submodules = listModules({ cfg, contribItems: contrib.list(cfg) }).suite?.submodules || []
      if (submodules.some((s) => s.name === reqModule)) {
        subModule = reqModule; module = suiteName; kind = 'suite-submodule'
        overlays = contrib.promotedDirs(cfg)
      } else {
        functionalRun = contrib.findModule(cfg, reqModule)
        if (!functionalRun) throw err(`unknown module "${reqModule}"; use modules to list them`)
        featureModule = functionalRun.module || functionalRun.session
        module = featureModule
        overlays = [functionalRun.dir]
        if (!p.all && !runOnly) runOnly = (functionalRun.caseIds || []).join(',')
        kind = 'functional'
      }
    } else {
      module = suiteName
      overlays = contrib.promotedDirs(cfg)
      if (subModule) kind = 'suite-submodule'
    }

    const now = new Date()
    const layer = p.layer || (p.session || functionalRun ? (cfg.target.layerDefaultFull || 'L0,L1,L2') : (cfg.target.layerDefault || 'L0,L1'))
    const label = p.runLabel || runLabel({ featureModule, subModule, suiteName, only: runOnly, layer })
    const runId = p.runId || runIdFor(label, resultsDir, now)
    const anchorId = p.anchorId || anchorStamp(now)
    const params = {
      user, layer, only: runOnly, module, subModule, featureModule,
      session: p.session || '', overlays, includeHold: !!p.includeHold,
      allowMutation: !!p.allowMutation, runLabel: label, kind,
    }
    current = { runId, startedAt: now.toISOString(), params }
    const started = { started: true, runId, label, module, subModule, featureModule, report: reportUrl(cfg.report.base, runId) }

    // Fire and forget: keep the control surface responsive.
    void (async () => {
      try {
        await executeRun({ cfg, adapter, runId, anchorId, params })
      } catch (e) {
        fs.mkdirSync(path.join(resultsDir, runId), { recursive: true })
        fs.appendFileSync(path.join(resultsDir, runId, 'progress.log'), `RUNNER ERROR ${e.message}\n`)
      } finally {
        current = null
        historyCache.at = 0
        if (wsRun) {
          try {
            const r = await contrib.saveFromRun({ cfg, resultsDir, runId, user, session: wsRun.session, wsDir: wsRun.dir, push: !!cfg.git.remote })
            if (process.env.FAC_VERBOSE) console.error(`[agent] saved ${r.cases?.length || 0} passed case(s) from ${runId}: ${r.push?.state}`)
            workspace.writeMeta(wsRun.dir, { lastRun: { runId, startedAt: now.toISOString() } })
          } catch (e) { if (process.env.FAC_VERBOSE) console.error(`[agent] save failed: ${e.message}`) }
        }
      }
    })()
    return started
  }

  const routes = {
    'GET /health': async () => ({
      ok: true, version, mode: 'agent', config: publicConfig(cfg),
      running: current, busy: busyInfo(), contrib: contrib.status(cfg),
      advice: busyInfo() ? 'runner is occupied, see busy.message' : 'ready',
    }),
    'GET /modules': async (q) => listModules({ cfg, contribItems: contrib.list(cfg), module: q.get('module') || '', author: q.get('author') || '' }),
    'GET /runs': async (q) => ({ running: current, runs: listRuns(Number(q.get('limit') || 10)) }),
    'GET /progress': async (q) => {
      const id = q.get('runId') || current?.runId || listRuns(1)[0]?.runId
      if (!id) throw err('no runs yet')
      const dir = path.join(resultsDir, id)
      const done = fs.existsSync(path.join(dir, 'observations.json'))
      const running = current?.runId === id
      const lines = fs.existsSync(path.join(dir, 'progress.log')) ? fs.readFileSync(path.join(dir, 'progress.log'), 'utf8').split('\n').filter(Boolean) : []
      return { runId: id, finished: done, running, crashed: !done && !running && lines.length > 0, totalLines: lines.length, lines: lines.slice(-Number(q.get('tail') || 40)) }
    },
    'GET /report': async (q) => {
      const id = q.get('runId') || current?.runId || listRuns(1)[0]?.runId
      if (!id) throw err('no runs yet')
      const o = readObs(id)
      return summarize(o, cfg.report.base, cfg.limits.maxFixRounds)
    },
    'GET /acceptance': async (q) => {
      const id = q.get('runId') || listRuns(1)[0]?.runId
      if (!id) throw err('no runs yet')
      let acceptance
      if (q.get('session')) {
        const w = workspace.get(cfg, q.get('user') || 'anonymous', q.get('session'))
        acceptance = w.meta?.acceptance
      }
      return computeAcceptance(readObs(id), acceptance, cfg.report.base)
    },
    'POST /acceptance': async (_q, body) => computeAcceptance(readObs(body.runId), body.acceptance, cfg.report.base),
    'POST /run': async (_q, body) => startRun(body),
    'GET /workspaces': async (q) => ({ workspaces: workspace.list(cfg, q.get('user') || undefined) }),
    'GET /workspaces/get': async (q) => workspace.get(cfg, q.get('user'), q.get('session')),
    'POST /workspaces/push': async (_q, body) => {
      const r = workspace.push({ cfg, ...body })
      return { ok: !r.rejected.length, ...r, validation: body.validate ? await body.validate(r.dir) : undefined }
    },
    'POST /workspaces/drop': async (_q, body) => workspace.drop(cfg, body.user, body.session),
    'GET /contrib': async (q) => ({ items: contrib.list(cfg, q.get('user') || undefined), status: contrib.status(cfg) }),
    'GET /contrib/get': async (q) => contrib.get(cfg, q.get('user'), q.get('session')),
    'GET /contrib/status': async () => contrib.status(cfg),
    'POST /contrib/save': async (_q, body) => {
      const w = workspace.get(cfg, body.user, body.session)
      const runId = body.runId || w.meta?.lastRun?.runId
      if (!runId) throw err(`workspace ${body.user}/${body.session} has no last run`)
      return contrib.saveFromRun({ cfg, resultsDir, runId, user: body.user, session: body.session, wsDir: w.dir })
    },
    'POST /contrib/push': async () => contrib.pushPending(cfg),
    'POST /contrib/promote': async (_q, body) => contrib.promote({ cfg, ...body }),
    'POST /probe': async (_q, body) => {
      if (current || [...probeJobs.values()].some((j) => !j.finished)) throw Object.assign(new Error('runner busy'), { code: 409, busy: busyInfo() })
      const id = Math.random().toString(36).slice(2, 10)
      const job = { id, user: body.user || 'anonymous', script: body.script || 'probe', startedAt: new Date().toISOString(), finished: false, output: '' }
      probeJobs.set(id, job)
      const steps = body.steps || []
      // A probe is adapter-driven too: run the named primitives with no assertions.
      void (async () => {
        const ctx = { config: cfg, runId: `probe-${id}`, anchorId: anchorStamp(), user: job.user, stepResults: {}, target: cfg.target }
        const P = { ...(adapter?.primitives || {}) }
        const out = []
        for (const s of steps) {
          const fn = P[s.use]
          if (!fn) { out.push({ use: s.use, ok: false, reason: 'primitive not registered' }); continue }
          try { out.push({ use: s.use, ...(await fn(ctx, s.with || {})) }) } catch (e) { out.push({ use: s.use, ok: false, reason: e.message }) }
        }
        job.output = JSON.stringify(out, null, 2)
        job.finished = true
        job.finishedAt = new Date().toISOString()
      })()
      return { started: true, probeId: id }
    },
    'GET /probe/result': async (q) => {
      const j = probeJobs.get(String(q.get('probeId') || ''))
      if (!j) throw err('unknown probeId', 404)
      return { ...j }
    },
  }

  /** Dispatch without HTTP: used by local MCP/CLI. q is a URLSearchParams. */
  async function handle(method, pathname, body = {}, q = new URLSearchParams()) {
    const key = `${method} ${pathname}`
    const fn = routes[key]
    if (!fn) throw err(`no route ${key}; available: ${Object.keys(routes).join(', ')}`, 404)
    return fn(q, body || {})
  }

  return { cfg, adapter, routes, handle, busyInfo, listRuns, startRun, get current() { return current } }
}
