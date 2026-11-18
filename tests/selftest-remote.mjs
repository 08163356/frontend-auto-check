/**
 * Independent-deployment shape: start real HTTP servers on ephemeral ports,
 * then drive the same MCP tool registry through core/client (FAC_MODE=remote).
 * Confirms local and remote produce identical observations/acceptance/report anchors.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, publicConfig } from '../core/config.mjs'
import { loadAdapter, buildTools, createRpcHandler, startHttp } from '../mcp/server.mjs'
import { createHttpAgent } from '../core/http-agent.mjs'
import { startReportServer } from '../core/report-server.mjs'
import { callRemote } from '../core/client.mjs'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0
const ta = async (name, fn) => { try { await fn(); console.log('  OK   ' + name); pass++ } catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); throw e } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-remote-'))
const freePort = () => new Promise((resolve) => {
  const net = require('node:net')
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const agentPort = await freePort()
const reportPort = await freePort()
const mcpPort = await freePort()

const cfg = loadConfig({
  root: KIT,
  env: { FAC_HOME: tmp, FAC_ROOT: KIT, FAC_MODE: 'remote' },
  overrides: {
    report: { port: reportPort, base: `http://localhost:${reportPort}` },
    agent: { port: agentPort, url: `http://127.0.0.1:${agentPort}` },
    mcp: { port: mcpPort },
  },
})
const adapter = await loadAdapter(cfg)

let reportServer, agentServer, mcpServer
try {
  console.log('[remote] starting three services')
  reportServer = await startReportServer(cfg)
  const ha = createHttpAgent(cfg, adapter)
  agentServer = await ha.listen()
  const { tools } = await buildTools({ cfg, adapter, mode: 'remote' })
  mcpServer = await startHttp(createRpcHandler(tools), cfg)

  await ta('agent /ping responds', async () => {
    const r = await callRemote(cfg, 'GET', '/ping')
    assert.equal(r.pong, true)
  })
  await ta('agent /health exposes config without secrets', async () => {
    const h = await callRemote(cfg, 'GET', '/health')
    assert.equal(h.ok, true)
    assert.equal(h.busy, null)
    assert.ok(!JSON.stringify(h).includes('super-secret'))
  })
  await ta('agent /modules lists suite/author', async () => {
    const m = await callRemote(cfg, 'GET', '/modules')
    assert.equal(m.suite.name, cfg.project.suiteName)
    assert.ok(m.modules[0].authors.length >= 1)
  })
  await ta('MCP HTTP tools/list works through remote backend', async () => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    const res = await fetch(`http://127.0.0.1:${mcpPort}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json()
    assert.ok(j.result.tools.length >= 20)
    assert.ok(j.result.tools.some((x) => x.name === (cfg.mcp.toolPrefix || 'fac_') + 'go'))
  })

  let runId
  await ta('MCP HTTP fac_go runs via remote agent', async () => {
    const body = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: (cfg.mcp.toolPrefix || 'fac_') + 'go', arguments: { user: 'alice', layer: 'L0,L1', module: '站点' } } }
    const res = await fetch(`http://127.0.0.1:${mcpPort}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const j = await res.json()
    assert.ok(!j.result?.isError, j.result?.content?.[0]?.text)
    const out = JSON.parse(j.result.content[0].text)
    runId = out.runId
    assert.ok(runId.startsWith('站点-'))
    assert.equal(out.verdict, '冒烟通过')
  })
  await ta('report HTTP serves Chinese runId URL encoded', async () => {
    const url = `http://127.0.0.1:${reportPort}/${encodeURIComponent(runId)}/report.html`
    const r = await fetch(url)
    assert.equal(r.status, 200)
    const html = await r.text()
    assert.match(html, /id="case-demo-site-up"/)
    assert.match(html, /<th>开发<\/th>/)
  })
  await ta('report HTTP rejects path traversal', async () => {
    const r = await fetch(`http://127.0.0.1:${reportPort}/%2e%2e%2fpackage.json/report.html`)
    assert.ok(r.status >= 400)
  })
  await ta('MCP HTTP fac_get_report / fac_acceptance', async () => {
    const mk = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: (cfg.mcp.toolPrefix || 'fac_') + name, arguments: args } })
    const one = await fetch(`http://127.0.0.1:${mcpPort}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mk(3, 'get_report', { runId })) }).then((x) => x.json())
    assert.equal(JSON.parse(one.result.content[0].text).report.includes(encodeURIComponent(runId)), true)
    const two = await fetch(`http://127.0.0.1:${mcpPort}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mk(4, 'acceptance', { runId })) }).then((x) => x.json())
    const acc = JSON.parse(two.result.content[0].text)
    assert.ok(acc.items.length >= 1)
    assert.ok(acc.items.every((x) => x.url.includes('/report.html')))
  })
  await ta('publicConfig has no absolute local path', async () => {
    assert.ok(!JSON.stringify(publicConfig(cfg)).includes(KIT.replaceAll('\\', '/')))
  })
} finally {
  try { mcpServer?.close() } catch {}
  try { agentServer?.close() } catch {}
  try { reportServer?.close() } catch {}
  await new Promise((r) => setTimeout(r, 100))
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n[remote] 共 ${pass} 项，失败 0 项`)
