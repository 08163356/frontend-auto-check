/**
 * Local end-to-end: full requirement-to-acceptance loop through MCP tools,
 * in-process, no server, no browser, no credentials.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../core/config.mjs'
import { loadAdapter, buildTools, createRpcHandler } from '../mcp/server.mjs'
import * as contrib from '../core/contrib.mjs'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0
const t = (name, fn) => { try { fn(); console.log('  OK   ' + name); pass++ } catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); throw e } }
const ta = async (name, fn) => { try { await fn(); console.log('  OK   ' + name); pass++ } catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); throw e } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-local-'))
const cfg = loadConfig({ root: KIT, env: { FAC_HOME: tmp, FAC_ROOT: KIT } })
const adapter = await loadAdapter(cfg)
const { tools } = await buildTools({ cfg, adapter, mode: 'local' })
const rpc = createRpcHandler(tools)
const P = cfg.mcp.toolPrefix || 'fac_'
const call = async (name, args = {}) => {
  const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: P + name, arguments: args } })
  assert.ok(!r.result?.isError, r.result?.content?.[0]?.text)
  return JSON.parse(r.result.content[0].text)
}

console.log('[local] MCP registry')
await ta('tools/list has the whole loop', async () => {
  const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const names = r.result.tools.map((x) => x.name)
  for (const n of ['feature_intake', 'case_scaffold', 'case_selfcheck', 'case_traps', 'go', 'run', 'progress', 'get_report', 'acceptance', 'workspace_push', 'workspace_list', 'workspace_drop', 'modules', 'contrib_list', 'contrib_get', 'contrib_promote', 'probe', 'probe_result', 'healthcheck', 'mode'])
    assert.ok(names.includes(P + n), `missing ${n}`)
  assert.ok(names.length >= 20)
})
await ta('mode = local, config has no secret', async () => {
  const m = await call('mode')
  assert.equal(m.mode, 'local')
  const s = JSON.stringify(m)
  assert.ok(!s.includes('super-secret'))
  assert.equal(m.config.report.base, 'http://localhost:9090')
})

console.log('[local] requirement intake → scaffold → selfcheck')
const material = `## 验收标准
1. 列表打开后能看到 4 条初始数据
2. 输入过滤词后只显示匹配项
3. 过滤结果集合与预期一致
4. 无匹配项时显示明确空态
5. 写操作需要人工确认后才放开
6. 每页默认显示 100 条
`
let acceptance
await ta('feature_intake extracts AC-1..6', async () => {
  const r = await call('feature_intake', { feature: '演示功能', material, entry: '列表页', observable: '过滤结果', writes: false })
  assert.equal(r.acceptance.length, 6)
  assert.deepEqual(r.missing, [])
  acceptance = r.acceptance
})
await ta('feature_intake reports missing info instead of inventing', async () => {
  const r = await call('feature_intake', { feature: 'x' })
  assert.ok(r.missing.length >= 2)
})
await ta('case_scaffold writes module/author/covers', async () => {
  const r = await call('case_scaffold', { feature: '演示功能', covers: ['AC-2'], module: '演示功能模块', author: 'alice' })
  assert.match(r.草稿, /module: 演示功能模块/)
  assert.match(r.草稿, /author: alice/)
  assert.match(r.草稿, /covers: \[AC-2\]/)
})
await ta('case_selfcheck rejects TODO / unknown primitive, accepts custom primitiveCode', async () => {
  const bad = 'id: x\ntitle: t\nsteps:\n  - id: s\n    use: TODO_p\nassert: []\n'
  const r1 = await call('case_selfcheck', { yaml: bad })
  assert.ok(r1.errors.length >= 2)
  const good = 'id: x\ntitle: t\nmodule: M\nauthor: a\ncovers: [AC-1]\nsteps:\n  - id: s\n    use: my-prim\nassert:\n  - type: result-ok\n    step: s\n'
  const r2 = await call('case_selfcheck', { yaml: good, primitiveCode: ["export const meta = [{ id: 'my-prim' }]"] })
  assert.equal(r2.errors.length, 0, JSON.stringify(r2.errors))
})
await ta('case_traps lists false-positive traps', async () => {
  const r = await call('case_traps')
  assert.ok(r.traps.length >= 5)
})

console.log('[local] probe → workspace → run → acceptance')
let runId
await ta('probe with adapter primitives returns structured output', async () => {
  const started = await call('probe', { user: 'alice', steps: [{ use: 'open-page', with: { page: 'demo' } }, { use: 'read-list', with: {} }] })
  assert.equal(started.started, true)
  let r
  for (let i = 0; i < 20; i++) { r = await call('probe_result', { probeId: started.probeId }); if (r.finished) break; await new Promise((x) => setTimeout(x, 50)) }
  assert.equal(r.finished, true)
  const out = JSON.parse(r.output)
  assert.equal(out[0].ok, true)
  assert.equal(out[1].count, 4)
})
const session = 'demo-feature'
const files = [
  { path: 'cases/L1/ws-pass.yaml', content: `id: ws-pass
title: 过滤：alpha 只匹配一项
layer: L1
priority: p1
automation: auto
writes: false
covers: [AC-2, AC-3]
dependsOn: [demo-site-up]
steps:
  - id: open
    use: open-page
    with: { page: demo }
  - id: custom
    use: ws-custom
    with: { }
  - id: f
    use: set-filter
    with: { value: alpha }
assert:
  - type: value-equals
    step: custom
    field: message
    expect: loaded
    desc: 沙箱自定义原语已被加载
  - type: count-equals
    step: f
    expect: 1
    desc: 过滤后只剩 1 项
  - type: set-equals
    step: f
    expect: [alpha]
    desc: 集合一致
` },
  { path: 'cases/L1/ws-fail.yaml', content: `id: ws-fail
title: 分页：默认每页 100 条
layer: L1
priority: p1
automation: auto
writes: false
covers: [AC-6]
dependsOn: [demo-site-up]
steps:
  - id: open
    use: open-page
    with: { page: demo }
  - id: rows
    use: read-list
    with: { }
assert:
  - type: count-equals
    step: rows
    expect: 100
    desc: 实际条数应为 100
` },
  { path: 'primitives/ws-custom.mjs', content: `export const meta = [{ id: 'ws-custom', desc: 'demo', mutation: false }]
export default function register(P) { P['ws-custom'] = async () => ({ ok: true, message: 'loaded' }) }
` },
]
await ta('workspace_push validates files and stamps module/author', async () => {
  const r = await call('workspace_push', { user: 'alice', session, files, replace: true, acceptance, feature: '演示功能模块', module: '演示功能模块', author: 'alice' })
  assert.equal(r.rejected.length, 0)
  assert.equal(r.module, '演示功能模块')
  assert.equal(r.author, 'alice')
  const wsPath = path.join(cfg.__workspacesDir, 'alice', session, 'cases/L1/ws-pass.yaml')
  const text = fs.readFileSync(wsPath, 'utf8')
  assert.match(text, /^module: 演示功能模块$/m)
  assert.match(text, /^author: alice$/m)
})
await ta('modules lists suite, submodules and authors', async () => {
  const m = await call('modules')
  assert.equal(m.suite.name, cfg.project.suiteName)
  assert.ok(m.suite.submodules.length >= 2)
  assert.ok(m.modules[0].authors.length >= 1)
})
await ta('go(session) produces Chinese module-dated runId and 3 verdict types', async () => {
  const g = await call('go', { user: 'alice', session, layer: 'L0,L1,L2' })
  assert.equal(g.outcome, 'failed')  // one intentionally wrong expectation
  runId = g.runId
  assert.match(runId, /^演示功能模块-\d{8}-\d{4}/)
  assert.ok(g.report.includes(encodeURIComponent(runId)))
  assert.ok(g.counts.passed >= 1 && g.counts.failed === 1)
})
await ta('progress finished and runner released', async () => {
  const p = await call('progress', { runId })
  assert.equal(p.finished, true)
  assert.equal(p.running, false)
})
await ta('acceptance returns 满足 / 不满足 / 待确认 with deep links', async () => {
  const a = await call('acceptance', { runId, user: 'alice', session })
  const st = a.items.map((x) => x.status)
  assert.ok(st.includes('满足') && st.includes('不满足') && st.includes('待确认'))
  const bad = a.items.find((x) => x.id === 'AC-6')
  assert.equal(bad.status, '不满足')
  assert.match(bad.url, /#case-ws-fail$/)
  assert.ok(a.items.every((x) => x.url.includes('/report.html')))
})
await ta('report.html has case anchors and module/author rows', async () => {
  const html = fs.readFileSync(path.join(cfg.__resultsDir, runId, 'report.html'), 'utf8')
  assert.match(html, /id="case-ws-pass"/)
  assert.match(html, /id="case-ws-fail"/)
  assert.match(html, /<th>模块<\/th>/)
  assert.match(html, /<th>开发<\/th>/)
})
await ta('run-meta.json records module/session/anchorId for busy classification', async () => {
  const m = JSON.parse(fs.readFileSync(path.join(cfg.__resultsDir, runId, 'run-meta.json'), 'utf8'))
  assert.equal(m.session, session)
  assert.match(m.anchorId, /^\d{8}T\d{6}Z$/)
})

console.log('[local] contrib saving + two-step promote')
await ta('only passed workspace cases are saved', async () => {
  let item
  for (let i = 0; i < 20 && !item; i++) {
    const r = await call('contrib_list', { user: 'alice' })
    item = r.items.find((x) => x.session === session)
    if (!item) await new Promise((x) => setTimeout(x, 100))
  }
  assert.ok(item, 'no saved item')
  assert.deepEqual(item.cases, ['ws-pass'])
  assert.equal(item.module, '演示功能模块')
  assert.equal(item.author, 'alice')
  assert.equal(item.push.state, 'pending')   // no git remote configured, honestly pending
  assert.ok(item.push.reason)
})
await ta('contrib_get returns reusable files', async () => {
  const g = await call('contrib_get', { user: 'alice', session })
  assert.ok(g.files.some((f) => f.path === 'cases/L1/ws-pass.yaml'))
  assert.ok(g.files.some((f) => f.path === 'primitives/ws-custom.mjs'))
  assert.equal(g.promoted, false)
})
await ta('promote without confirm only asks the question', async () => {
  const r = await call('contrib_promote', { user: 'alice', session })
  assert.equal(r.needConfirm, true)
  assert.equal(r.promoted, false)
  assert.match(r.question, /Confirm adding/)
  const again = await call('contrib_get', { user: 'alice', session })
  assert.equal(again.promoted, false)
})
await ta('promote with explicit confirm joins the suite', async () => {
  const r = await call('contrib_promote', { user: 'alice', session, confirm: true, by: 'alice' })
  assert.equal(r.promoted, true)
  const g = await call('contrib_get', { user: 'alice', session })
  assert.equal(g.promoted, true)
})
await ta('suite run includes the promoted module as overlay', async () => {
  const g = await call('go', { user: 'alice', module: cfg.project.suiteName, layer: 'L0,L1,L2' })
  assert.ok(g.runId.startsWith(cfg.project.suiteName + '-'))
  assert.ok(g.report.includes(encodeURIComponent(g.runId)))
})
await ta('run by submodule only executes that submodule', async () => {
  const g = await call('go', { user: 'alice', module: '站点', layer: 'L0,L1' })
  assert.ok(g.runId.startsWith('站点-'))
  assert.ok(g.total >= 1)
})

console.log('[local] busy / workspace management')
await ta('healthcheck shows no secret and busy is null when idle', async () => {
  const h = await call('healthcheck')
  assert.equal(h.mode, 'local')
  assert.equal(h.busy, null)
  assert.ok(!JSON.stringify(h).includes('super-secret'))
})
await ta('workspace_list / workspace_drop', async () => {
  const l = await call('workspace_list', { user: 'alice' })
  assert.ok(l.workspaces.some((x) => x.session === session))
  const d = await call('workspace_drop', { user: 'alice', session })
  assert.equal(d.dropped, true)
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n[local] 共 ${pass} 项，失败 0 项`)
