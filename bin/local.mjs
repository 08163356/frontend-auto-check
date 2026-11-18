#!/usr/bin/env node
/**
 * Local one-shot loop. NO server, NO runner host, NO browser, NO credentials.
 * Everything happens in-process with the demo adapter (or your own adapter).
 *
 *   node bin/local.mjs demo
 *   node bin/local.mjs --user alice --module 文件列表
 *   node bin/local.mjs --user alice --session my-feature
 *   node bin/local.mjs --report-server      # also serve report.html over localhost
 */
import { loadConfig, ensureDirs } from '../core/config.mjs'
import { loadAdapter } from '../mcp/server.mjs'
import { createAgent } from '../core/agent.mjs'
import { computeAcceptance } from '../core/acceptance.mjs'
import { startReportServer } from '../core/report-server.mjs'
import * as workspace from '../core/workspace.mjs'
import * as contrib from '../core/contrib.mjs'
import { listModules } from '../core/modules.mjs'
import { reportUrl } from '../core/labels.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (/^no-/.test(k)) { out[k.slice(3)] = false; continue }
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
      out[k] = v
    } else out._.push(a)
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const cfg = loadConfig({ root: args.root || process.env.FAC_ROOT || process.cwd() })
ensureDirs(cfg)
const adapter = await loadAdapter(cfg)
const agent = createAgent({ cfg, adapter })

const user = String(args.user || 'local-user')
const layer = args.layer || 'L0,L1,L2'

/** A complete requirement-to-acceptance loop, all in-process. */
async function fullDemo() {
  console.log('=== frontend-auto-check / local demo (zero dependencies, no server) ===\n')

  // 1. requirement → acceptance criteria
  const material = `## 验收标准
1. 列表页打开后能看到 4 条初始数据
2. 输入过滤词后只显示匹配项
3. 过滤结果集合与预期一致
4. 无匹配项时显示明确空态
5. 写操作需要人工确认后才放开
6. 每页默认显示 100 条
`
  const { normalizeAcceptance } = await import('../mcp/intake.mjs')
  const acceptance = normalizeAcceptance(null, material)
  console.log(`[1] 拆出 ${acceptance.length} 条验收点: ${acceptance.map((a) => a.id).join(', ')}`)

  // 2. push a personal workspace with 2 custom cases + 1 custom primitive
  const session = 'demo-feature'
  const files = [
    {
      path: 'cases/L1/ws-filter-alpha.yaml',
      content: `id: ws-filter-alpha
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
  - id: f
    use: set-filter
    with: { value: alpha }
assert:
  - type: count-equals
    step: f
    expect: 1
    desc: 过滤后只剩 1 项
`,
    },
    {
      path: 'cases/L1/ws-default-100.yaml',
      content: `id: ws-default-100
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
`,
    },
    {
      path: 'primitives/ws-extra.mjs',
      content: `export const meta = [{ id: 'ws-extra', desc: '示例自定义原语', mutation: false }]
export default function register(P) { P['ws-extra'] = async () => ({ ok: true, message: 'custom primitive loaded' }) }
`,
    },
  ].map((f) => ({ path: f.path, base64: Buffer.from(f.content, 'utf8').toString('base64') }))
  const push = workspace.push({ cfg, user, session, files, replace: true, acceptance, feature: '演示功能模块', module: '演示功能模块', author: user })
  console.log(`[2] 推入沙箱 ${user}/${session}: 写入 ${push.written.length} 文件，拒收 ${push.rejected.length}`)

  // 3. module registry
  const mods = listModules({ cfg, contribItems: contrib.list(cfg) })
  console.log(`[3] 模块: ${mods.suite?.name} (${mods.suite?.caseCount} 条, ${mods.suite?.submodules.length} 子模块), 功能模块 ${mods.functionalModules.length} 个`)

  // 4. run the workspace
  const started = await agent.startRun({ user, session, layer })
  console.log(`[4] 开跑 ${started.runId} (${started.label})`)
  const t0 = Date.now()
  while (agent.current && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 100))
  const obsPath = `${cfg.__resultsDir}/${started.runId}/observations.json`
  const { readFileSync, existsSync } = await import('node:fs')
  if (!existsSync(obsPath)) throw new Error('run did not produce observations.json')
  const obs = JSON.parse(readFileSync(obsPath, 'utf8'))
  console.log(`[5] 结论 ${obs.verdict}: ${JSON.stringify(obs.counts)}`)

  // 5. acceptance with deep links
  const acc = computeAcceptance(obs, acceptance, cfg.report.base)
  console.log('[6] 逐条验收:')
  for (const i of acc.items) console.log(`    [${i.status}] ${i.id} ${i.reason.slice(0, 90)}\n         ${i.url}`)

  // 6. only passing cases are saved
  const saved = await contrib.saveFromRun({ cfg, resultsDir: cfg.__resultsDir, runId: started.runId, user, session, wsDir: push.dir, push: false })
  console.log(`[7] 跑通入库: ${saved.saved ? saved.cases.join(', ') : saved.reason}`)

  // 7. two-step promote: no confirm → question only (skip if nothing was saved)
  if (saved.saved) {
    const ask = await contrib.promote({ cfg, user, session, push: false })
    console.log(`[8] 加入冒烟测试需确认: ${ask.needConfirm ? ask.question : 'already promoted'}`)
  } else {
    console.log('[8] 本轮没有跑通的用例，跳过「加入冒烟测试」询问')
  }

  console.log('\n=== 本地闭环完成 ===')
  console.log('报告文件: ' + `${cfg.__resultsDir}/${started.runId}/report.html`)
  console.log('报告网址: ' + reportUrl(cfg.report.base, started.runId))
  console.log('（未启动报告服务时，用 file:// 打开上面的文件即可；或加 --report-server）')
  return { started, obs, acc, saved }
}

const result = args._.includes('demo') ? await fullDemo() : await (async () => {
  const started = await agent.startRun({ user, layer, module: args.module, subModule: args['sub-module'], session: args.session, only: args.only })
  const t0 = Date.now()
  while (agent.current && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 100))
  const rep = await agent.handle('GET', '/report', {}, new URLSearchParams({ runId: started.runId }))
  console.log(JSON.stringify({ ...started, verdict: rep.verdict, counts: rep.counts, report: rep.report, next: rep.next }, null, 2))
  return { started, rep }
})()

if (args['report-server']) {
  const server = await startReportServer(cfg)
  console.log(`报告服务: ${cfg.report.base}/${encodeURIComponent(result.started.runId)}/report.html`)
  console.log('Ctrl+C 退出')
  process.on('SIGINT', () => { server.close(); process.exit(0) })
} else {
  // allow the fire-and-forget save to flush
  await new Promise((r) => setTimeout(r, 200))
}
