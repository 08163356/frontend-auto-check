/**
 * Generic MCP server for the requirement-to-acceptance loop.
 *
 * Two transports, one tool registry:
 *   stdio  — `node mcp/server.mjs`              (any IDE / AI, local mode, no server needed)
 *   HTTP   — `node mcp/server.mjs --http`       (shared deployment, Streamable-HTTP-like JSON-RPC)
 *
 * Two execution backends, selected by FAC_MODE:
 *   local  — in-process agent.handle(); no runner host, no network, no credentials
 *   remote — core/client.mjs calls the agent over HTTP with a bearer token
 *
 * Tool names are generic and configurable via cfg.mcp.toolPrefix (default "fac_").
 */
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { loadConfig, publicConfig, ensureDirs } from '../core/config.mjs'
import { createAgent } from '../core/agent.mjs'
import { callRemote, waitRun } from '../core/client.mjs'
import { intakeTools } from './intake.mjs'
import { computeAcceptance } from '../core/acceptance.mjs'

export function loadAdapter(cfg) {
  return import(pathToFileURL(cfg.__adapterPath).href + '?t=' + Date.now()).then((m) => m.default || m.adapter || m)
}

export async function buildTools({ cfg, adapter, mode }) {
  const prefix = cfg.mcp.toolPrefix || 'fac_'
  let agent = null
  if (mode === 'local') {
    ensureDirs(cfg)
    agent = createAgent({ cfg, adapter })
  }
  const dispatch = mode === 'local'
    ? async (method, pathname, body, q = {}) => {
        const search = new URLSearchParams()
        for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') search.set(k, String(v))
        return agent.handle(method, pathname, body, search)
      }
    : async (method, pathname, body, q = {}) => {
        const search = new URLSearchParams()
        for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') search.set(k, String(v))
        const s = search.toString()
        return callRemote(cfg, method, pathname + (s ? '?' + s : ''), body)
      }

  const T = (name, description, inputSchema, handler) => ({ name: prefix + name, description, inputSchema: { type: 'object', properties: inputSchema.properties || {}, required: inputSchema.required || [] }, handler })
  const tools = []

  // ---- requirement intake ----
  for (const t of intakeTools({ cfg, adapter })) tools.push({ ...t, name: prefix + t.name })

  // ---- one-shot entry ----
  tools.push(T('go',
    '【One-shot, preferred】Run a whole loop: environment check → start run → wait → return summary with report URL. ' +
    'module="<suite name>" runs the main suite; module="<submodule>" or module="<feature module>" runs only that part; ' +
    'session runs a personal workspace. If the runner is busy, returns outcome="busy" with an ETA — show it verbatim and do not retry aggressively.',
    {
      properties: {
        user: { type: 'string', description: 'required. Ask the human, never invent.' },
        layer: { type: 'string' }, only: { type: 'string' },
        module: { type: 'string' }, subModule: { type: 'string' }, session: { type: 'string' },
        readonly: { type: 'boolean' }, all: { type: 'boolean' },
        wait: { type: 'boolean', description: 'wait for completion (default true)' },
      }, required: ['user'],
    },
    async (a) => {
      if (!a.user) return { outcome: 'error', next: 'user is required; ask the human' }
      const layer = a.layer || (a.readonly ? 'L0,L1' : (a.session ? 'L0,L1,L2' : 'L0,L1,L2'))
      let started
      try {
        started = await dispatch('POST', '/run', { user: a.user, layer, only: a.only, module: a.module, subModule: a.subModule, session: a.session, all: a.all, allowMutation: !a.readonly })
      } catch (e) {
        if (e.status === 409 && e.body?.busy) return { outcome: 'busy', exitCode: 4, ...e.body.busy }
        throw e
      }
      if (a.wait === false) return { outcome: 'started', ...started }
      const p = await waitRun(dispatch, started.runId)
      if (p.crashed) return { outcome: 'crashed', runId: started.runId, next: 'runner crashed; inspect progress.log and hand it to a human' }
      const rep = await dispatch('GET', '/report', undefined, { runId: started.runId })
      let acceptance, contribResult
      if (a.session) {
        acceptance = await dispatch('GET', '/acceptance', undefined, { runId: started.runId, user: a.user, session: a.session }).catch((e) => ({ error: e.message }))
        contribResult = await dispatch('GET', '/contrib', undefined, { user: a.user }).catch(() => null)
      }
      return {
        outcome: rep.verdict === '冒烟通过' ? 'passed' : rep.verdict === '冒烟不通过' ? 'failed' : 'invalid',
        ...rep, acceptance,
        contrib: contribResult?.items?.find((x) => x.session === a.session) || undefined,
      }
    }))

  tools.push(T('run',
    'Start a run immediately (returns runId). Poll with run_progress; then get_report.',
    { properties: { user: { type: 'string' }, layer: { type: 'string' }, only: { type: 'string' }, module: { type: 'string' }, subModule: { type: 'string' }, session: { type: 'string' }, all: { type: 'boolean' } }, required: ['user'] },
    async (a) => {
      try { return await dispatch('POST', '/run', a) }
      catch (e) { if (e.status === 409 && e.body?.busy) return { started: false, ...e.body.busy }; throw e }
    }))

  tools.push(T('progress', 'Poll a run until finished:true and running:false.',
    { properties: { runId: { type: 'string' }, tail: { type: 'number' } } },
    (a) => dispatch('GET', '/progress', undefined, a)))
  tools.push(T('get_report', 'Full run summary: verdict, counts, notPassed with case anchors, next.',
    { properties: { runId: { type: 'string' } } },
    (a) => dispatch('GET', '/report', undefined, { runId: a.runId })))
  tools.push(T('list_runs', 'Recent runs with report URLs.', { properties: { limit: { type: 'number' } } },
    (a) => dispatch('GET', '/runs', undefined, a)))

  // ---- acceptance ----
  tools.push(T('acceptance',
    '【Last step】Per-criterion verdict 满足 / 不满足 / 待确认, each with reason and a deep-linked report URL. ' +
    'Send status/reason/url to the human verbatim. "不满足" is a product issue — never change the assertion to make it pass.',
    { properties: { runId: { type: 'string' }, user: { type: 'string' }, session: { type: 'string' }, acceptance: { type: 'array', items: { type: 'object' } } } },
    async (a) => a.acceptance
      ? dispatch('POST', '/acceptance', { runId: a.runId, acceptance: a.acceptance })
      : dispatch('GET', '/acceptance', undefined, a)))

  // ---- workspace ----
  tools.push(T('workspace_push',
    'Push case YAML / custom primitives / fixtures into your personal workspace. ' +
    'files: [{path, content}] (content is plain text; binary use base64). ' +
    'Automatically stamps module / author / contributors and validates against the adapter.',
    { properties: { user: { type: 'string' }, session: { type: 'string' }, files: { type: 'array', items: { type: 'object' } }, replace: { type: 'boolean' }, acceptance: { type: 'array', items: { type: 'object' } }, feature: { type: 'string' }, module: { type: 'string' }, author: { type: 'string' } }, required: ['user', 'session', 'files'] },
    async (a) => {
      const files = (a.files || []).map((f) => ({
        path: f.path,
        base64: f.base64 || Buffer.from(String(f.content ?? ''), 'utf8').toString('base64'),
      }))
      return dispatch('POST', '/workspaces/push', { user: a.user, session: a.session, files, replace: a.replace, acceptance: a.acceptance, feature: a.feature, module: a.module, author: a.author })
    }))
  tools.push(T('workspace_list', 'List personal workspaces.', { properties: { user: { type: 'string' } } },
    (a) => dispatch('GET', '/workspaces', undefined, a)))
  tools.push(T('workspace_drop', 'Delete a personal workspace.', { properties: { user: { type: 'string' }, session: { type: 'string' } }, required: ['user', 'session'] },
    (a) => dispatch('POST', '/workspaces/drop', a)))

  // ---- probe ----
  tools.push(T('probe',
    'Run a short probe against the real target using adapter primitives. Returns probeId immediately; poll probe_result. ' +
    'Use it to confirm real labels/selectors before writing them into a case. One probe at a time.',
    { properties: { user: { type: 'string' }, steps: { type: 'array', items: { type: 'object' } } }, required: ['steps'] },
    async (a) => {
      try { return { started: true, ...(await dispatch('POST', '/probe', { user: a.user, steps: a.steps })), next: 'poll probe_result(probeId) until finished' } }
      catch (e) { if (e.status === 409 && e.body?.busy) return { started: false, ...e.body.busy }; throw e }
    }))
  tools.push(T('probe_result', 'Get probe output.', { properties: { probeId: { type: 'string' } }, required: ['probeId'] },
    (a) => dispatch('GET', '/probe/result', undefined, a)))

  // ---- modules / contrib ----
  tools.push(T('modules',
    '【Who built what】List the main suite, its submodules, and saved feature modules with case counts, authors, contributors and how to run each. Filter by module / author.',
    { properties: { module: { type: 'string' }, author: { type: 'string' } } },
    (a) => dispatch('GET', '/modules', undefined, a)))
  tools.push(T('contrib_list', 'List cases that passed in a workspace and were saved for everyone, with push status and authorship.',
    { properties: { user: { type: 'string' } } },
    (a) => dispatch('GET', '/contrib', undefined, a)))
  tools.push(T('contrib_get', 'Get all files of a saved feature module; the files can be pushed straight into another workspace.',
    { properties: { user: { type: 'string' }, session: { type: 'string' } }, required: ['user', 'session'] },
    (a) => dispatch('GET', '/contrib/get', undefined, a)))
  tools.push(T('contrib_push', 'Retry pushing saved modules that are still pending (e.g. after credentials were configured).',
    { properties: {} }, () => dispatch('POST', '/contrib/push', {})))
  tools.push(T('contrib_promote',
    'Add a passed feature module to the main suite. TWO STEPS: call without confirm to get a question; ' +
    'ask the human verbatim; only after explicit approval call again with confirm:true. Never auto-confirm.',
    { properties: { user: { type: 'string' }, session: { type: 'string' }, confirm: { type: 'boolean' }, by: { type: 'string' } }, required: ['user', 'session'] },
    (a) => dispatch('POST', '/contrib/promote', a)))

  // ---- health / mode ----
  tools.push(T('healthcheck', 'Runner health, current holder with ETA, configuration (no secrets), contrib push status.',
    { properties: {} },
    async () => mode === 'local'
      ? { ...(await dispatch('GET', '/health')), mode: 'local' }
      : { config: publicConfig(cfg), ...(await dispatch('GET', '/health').catch((e) => ({ error: e.message }))), mode: 'remote' }))
  tools.push(T('mode', 'Which backend is active and what it means.', { properties: {} },
    () => ({ mode, local: mode === 'local', config: publicConfig(cfg), note: mode === 'local' ? 'in-process agent, no runner host needed' : 'HTTP agent at cfg.agent.url' })))

  return { tools, dispatch, agent }
}

// ------------------------------------------------------------------ JSON-RPC

function okR(id, result) { return { jsonrpc: '2.0', id, result } }
function failR(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } } }

export function createRpcHandler(tools) {
  const map = new Map(tools.map((t) => [t.name, t]))
  return async function handle(body) {
    if (!body || typeof body !== 'object') return failR(null, -32600, 'invalid request')
    const { id, method, params } = body
    if (method === 'initialize') return okR(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'frontend-auto-check', version: '0.1.0' } })
    if (method === 'notifications/initialized' || method === 'initialized' || method === 'ping') return method === 'ping' ? okR(id, {}) : undefined
    if (method === 'tools/list') return okR(id, { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) })
    if (method === 'tools/call') {
      const t = map.get(params?.name)
      if (!t) return failR(id, -32602, `unknown tool: ${params?.name}`)
      try {
        const out = await t.handler(params.arguments || {})
        return okR(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] })
      } catch (e) {
        if (e.status === 409 && e.body?.busy) return okR(id, { content: [{ type: 'text', text: JSON.stringify({ outcome: 'busy', ...e.body.busy }, null, 2) }] })
        return okR(id, { content: [{ type: 'text', text: `execution failed: ${e.message}` }], isError: true })
      }
    }
    if (id !== undefined) return failR(id, -32601, `unsupported method: ${method}`)
    return undefined
  }
}

/** stdio transport: one JSON-RPC message per line. */
export function startStdio(rpc) {
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', async (chunk) => {
    buf += chunk
    for (;;) {
      const i = buf.indexOf('\n')
      if (i < 0) break
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let body
      try { body = JSON.parse(line) } catch { continue }
      const r = await rpc(body)
      if (r !== undefined) process.stdout.write(JSON.stringify(r) + '\n')
    }
  })
}

/** HTTP transport: POST / with JSON-RPC body, GET /ping. */
export function startHttp(rpc, cfg) {
  const server = http.createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization' }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
    if (req.method === 'GET' && (req.url === '/ping' || req.url === '/health')) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ pong: true, name: 'frontend-auto-check', tools: 'see tools/list' }))
    }
    if (req.method !== 'POST') { res.writeHead(405, cors); return res.end() }
    if (cfg.__mcpToken && req.headers.authorization !== `Bearer ${cfg.__mcpToken}`) {
      res.writeHead(401, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'unauthorized' }))
    }
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = null }
      const r = await rpc(body)
      res.writeHead(r === undefined ? 202 : 200, { ...cors, 'content-type': 'application/json' })
      res.end(r === undefined ? '' : JSON.stringify(r))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(cfg.mcp.port, cfg.mcp.host, () => resolve(server))
  })
}

export async function main(argv = process.argv.slice(2)) {
  const httpMode = argv.includes('--http')
  const cfg = loadConfig({ root: argv.includes('--root') ? argv[argv.indexOf('--root') + 1] : process.cwd() })
  const mode = process.env.FAC_MODE || (httpMode ? 'remote' : 'local')
  const adapter = await loadAdapter(cfg)
  const { tools } = await buildTools({ cfg, adapter, mode })
  const rpc = createRpcHandler(tools)
  if (httpMode) {
    const server = await startHttp(rpc, cfg)
    console.error(`[mcp] HTTP on ${cfg.mcp.host}:${cfg.mcp.port}, mode=${mode}, tools=${tools.length}`)
    return server
  }
  startStdio(rpc)
  console.error(`[mcp] stdio ready, mode=${mode}, tools=${tools.length}`)
  return null
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  main().catch((e) => { console.error('[mcp] fatal:', e); process.exit(1) })
}
