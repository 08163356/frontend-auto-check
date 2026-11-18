// Pure-function regression: config, labels, busy, acceptance, modules, overlay, workspace, contrib.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, publicConfig } from '../core/config.mjs'
import { safeLabel, stamp, anchorStamp, isRunId, runLabel, runIdFor, moduleOf, caseUrl, reportUrl } from '../core/labels.mjs'
import { estimateBusy, parseProgress, classify, historyEstimateMs } from '../core/busy.mjs'
import { computeAcceptance, collectAcIds } from '../core/acceptance.mjs'
import { summarize } from '../core/summary.mjs'
import { readSuiteCases, listModules } from '../core/modules.mjs'
import { parseYaml } from '../core/yaml.mjs'
import { stampCaseYaml } from '../core/workspace.mjs'
import { pickPassed } from '../core/contrib.mjs'
import { resolveOverlayRefs } from '../core/overlay.mjs'

let pass = 0
const t = (name, fn) => { try { fn(); console.log('  OK   ' + name); pass++ } catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); throw e } }
const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

console.log('[core] labels / config')
t('config defaults contain no credential and only localhost', () => {
  const cfg = loadConfig({ root: KIT, env: {} })
  assert.equal(cfg.__agentToken, '')
  assert.equal(cfg.git.remote, '')
  assert.match(cfg.report.base, /localhost/)
  assert.match(cfg.agent.url, /localhost/)
})
t('env override wins over project.yaml', () => {
  const cfg = loadConfig({ root: KIT, env: { FAC_PROJECT_NAME: 'x', FAC_REPORT_PORT: '9999' } })
  assert.equal(cfg.project.name, 'x')
  assert.equal(cfg.report.port, 9999)
})
t('publicConfig never leaks token or absolute paths', () => {
  const cfg = loadConfig({ root: KIT, env: { FAC_AGENT_TOKEN: 'super-secret' } })
  const pub = JSON.stringify(publicConfig(cfg))
  assert.ok(!pub.includes('super-secret'))
  assert.ok(!pub.includes(KIT.replaceAll('\\', '/')))
})
t('safeLabel keeps Chinese, strips punctuation, truncates', () => {
  assert.equal(safeLabel('跨目录 搜索/分页！', 24), '跨目录-搜索-分页')
  assert.equal(safeLabel('a  b', 8), 'a-b')
})
t('stamp / anchorStamp formats', () => {
  const d = new Date('2026-11-17T09:06:00+08:00')
  assert.match(stamp(d), /^20261117-\d{4}$/)
  assert.match(anchorStamp(d), /^\d{8}T\d{6}Z$/)
})
t('isRunId accepts legacy + Chinese, rejects traversal', () => {
  assert.ok(isRunId('go-20261116T093642Z'))
  assert.ok(isRunId('跨目录搜索分页-20261117-0900'))
  assert.ok(isRunId('冒烟测试-全量-20261116-0936-2'))
  assert.ok(!isRunId('../etc/passwd'))
  assert.ok(!isRunId('a/20261117-0900'))
})
t('runLabel: suite / submodule / feature', () => {
  assert.equal(runLabel({ suiteName: '冒烟测试', layer: 'L0,L1,L2' }), '冒烟测试-full')
  assert.equal(runLabel({ suiteName: '冒烟测试', subModule: '文件列表' }), '文件列表')
  assert.equal(runLabel({ suiteName: '冒烟测试', featureModule: '跨目录搜索分页' }), '跨目录搜索分页')
})
t('runIdFor appends -2 on collision', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-labels-'))
  const d = new Date('2026-11-17T09:00:00+08:00')
  const a = runIdFor('站点', tmp, d)
  fs.mkdirSync(path.join(tmp, a))
  assert.equal(a, '站点-20261117-0900')
  assert.equal(runIdFor('站点', tmp, d), '站点-20261117-0900-2')
  fs.rmSync(tmp, { recursive: true, force: true })
})
t('moduleOf uses explicit field then config rules', () => {
  assert.equal(moduleOf({ module: 'H5' }), 'H5')
  assert.equal(moduleOf({ __file: 'cases/L1/pay.yaml' }, [{ match: 'pay', module: '结算' }]), '结算')
  assert.equal(moduleOf({ title: '列表：xx' }), '列表')
})
t('URLs encode Chinese runId and caseId', () => {
  assert.equal(reportUrl('http://localhost:9090', '站点-20261117-0900'), 'http://localhost:9090/%E7%AB%99%E7%82%B9-20261117-0900/report.html')
  assert.ok(caseUrl('http://localhost:9090', '站点-20261117-0900', '用例--甲').includes('#case-%E7%94%A8%E4%BE%8B--%E7%94%B2'))
})

console.log('[core] busy estimation')
t('classify', () => {
  assert.equal(classify({ featureModule: 'x' }), 'sandbox')
  assert.equal(classify({ only: 'a' }), 'only')
  assert.equal(classify({ layer: 'L0,L1,L2' }), 'full')
})
t('parseProgress', () => {
  const p = parseProgress('PLAN 37 条\nSTART a\n  passed           a\nSTART b\n  failed           b\n')
  assert.deepEqual(p, { planned: 37, started: 2, ended: 2 })
})
t('history median + scaling', () => {
  const h = [{ kind: 'full', total: 37, durationMs: 40 * 60000 }, { kind: 'full', total: 36, durationMs: 38 * 60000 }]
  assert.equal(Math.round(historyEstimateMs(h, 'full', 37).ms / 60000), 39)
  assert.ok(historyEstimateMs(h, 'readonly', 10).ms === null)
})
t('estimateBusy: fallback, ETA, message, holder fields', () => {
  const now = new Date('2026-11-17T10:00:00Z')
  const b = estimateBusy({ holder: { kind: 'run', user: 'alice', runId: 'r1', startedAt: new Date(now - 5 * 60000).toISOString(), params: { layer: 'L0,L1,L2', module: '冒烟测试' } }, now })
  assert.equal(b.etaMin, 35)
  assert.match(b.basis, /default 40 min/)
  assert.match(b.message, /about 35 min remaining/)
  assert.equal(b.holder.module, '冒烟测试')
  assert.ok(b.retryAfter && b.retryAfterLocal)
})
t('estimateBusy: progress extrapolation weighted', () => {
  const now = new Date('2026-11-17T10:00:00Z')
  const b = estimateBusy({ holder: { kind: 'run', user: 'a', runId: 'r', startedAt: new Date(now - 20 * 60000).toISOString(), params: { layer: 'L0,L1,L2' } }, progress: { planned: 37, ended: 10 }, history: [{ kind: 'full', total: 37, durationMs: 40 * 60000 }], now })
  assert.ok(b.etaMin >= 15 && b.etaMin <= 60)
  assert.match(b.basis, /progress 10\/37/)
})

console.log('[core] acceptance / summary')
t('collectAcIds sorted', () => assert.deepEqual(collectAcIds([{ covers: ['AC-3', 'AC-1'] }]), ['AC-1', 'AC-3']))
t('computeAcceptance: 满足 / 不满足 / 待确认', () => {
  const run = { runId: '跨目录-20261117-0900', verdict: '冒烟不通过', cases: [
    { id: 'a', status: 'passed', covers: ['AC-1'], assertResults: [] },
    { id: 'b', status: 'failed', covers: ['AC-2'], assertResults: [{ desc: 'count', pass: false, evidence: 'actual 4, expect 100' }] },
    { id: 'c', status: 'agent_failed', covers: ['AC-3'], notes: 'timeout' },
  ], deferred: [] }
  const r = computeAcceptance(run, null, 'http://localhost:9090')
  assert.deepEqual(r.summary, { 满足: 1, 不满足: 1, 待确认: 1 })
  assert.equal(r.items[1].reason.includes('actual 4, expect 100'), true)
  assert.ok(r.items[0].url.includes('#case-a'))
  assert.match(r.next, /never weaken/)
})
t('computeAcceptance: uncovered criterion → 待确认', () => {
  const r = computeAcceptance({ runId: 'r', cases: [] }, [{ id: 'AC-9', desc: 'x' }], 'http://localhost:9090')
  assert.equal(r.items[0].status, '待确认')
  assert.match(r.items[0].reason, /no case covers/)
})
t('summarize has notPassed urls and next', () => {
  const s = summarize({ runId: 'r', verdict: '冒烟不通过', cases: [{ id: 'x', status: 'failed', notes: 'n' }], counts: { failed: 1 } }, 'http://localhost:9090')
  assert.equal(s.notPassed[0].url, 'http://localhost:9090/r/report.html#case-x')
  assert.ok(s.next.length > 20)
})

console.log('[core] yaml / modules / workspace / contrib')
t('parseYaml handles inline seq/map, block list, folded text', () => {
  const c = parseYaml('id: a\ncovers: [AC-1, AC-2]\nwith: { value: 3, ok: true }\nsteps:\n  - id: s\n    use: open\nnotes: >\n  hello\n  world\n')
  assert.deepEqual(c.covers, ['AC-1', 'AC-2'])
  assert.equal(c.with.value, 3)
  assert.equal(c.steps[0].use, 'open')
  assert.equal(c.notes, 'hello world')
})
t('readSuiteCases/listModules expose authors and submodules', () => {
  const cfg = loadConfig({ root: KIT, env: {} })
  const cases = readSuiteCases(cfg)
  assert.ok(cases.length >= 4)
  assert.ok(cases.every((c) => c.author && c.module))
  const m = listModules({ cfg, contribItems: [] })
  assert.equal(m.suite.name, cfg.project.suiteName)
  assert.ok(m.suite.submodules.length >= 2)
  assert.ok(m.modules[0].authors.length >= 1)
  assert.match(m.boundaryPolicy, /empty|空|boundary/i)
})
t('author filter (author or contributors)', () => {
  const cfg = loadConfig({ root: KIT, env: {} })
  const m = listModules({ cfg, contribItems: [{ user: 'bob', session: 's', module: 'M', author: 'alice', contributors: ['bob'], cases: ['c'] }], author: 'bob' })
  assert.equal(m.functionalModules.length, 1)
})
t('stampCaseYaml preserves original author and appends contributor', () => {
  const one = stampCaseYaml('id: a\ntitle: t\nsteps: []\n', { author: 'alice', module: 'X' })
  assert.match(one, /^author: alice$/m)
  assert.match(one, /^module: X$/m)
  const two = stampCaseYaml(one, { author: 'bob', module: 'X' })
  assert.match(two, /^author: alice$/m)
  assert.match(two, /contributors: \[alice, bob\]/)
})
t('pickPassed requires all matrix instances passed; ignores mainline', () => {
  const r = pickPassed({ cases: [
    { id: 'm--a', baseId: 'm', status: 'passed', overlay: true },
    { id: 'm--b', baseId: 'm', status: 'failed', overlay: true },
    { id: 'n', status: 'passed', overlay: true },
    { id: 'main', status: 'passed', overlay: false },
  ] })
  assert.deepEqual(r.passed, ['n'])
  assert.equal(r.notPassed[0].id, 'm')
})
t('resolveOverlayRefs searches multiple dirs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-ov-'))
  const d2 = path.join(tmp, 'b'); fs.mkdirSync(path.join(d2, 'fixtures'), { recursive: true })
  fs.writeFileSync(path.join(d2, 'fixtures', 'x.json'), '{}')
  assert.equal(resolveOverlayRefs('$overlay/fixtures/x.json', [path.join(tmp, 'a'), d2]), path.join(d2, 'fixtures', 'x.json'))
  fs.rmSync(tmp, { recursive: true, force: true })
})

console.log(`\n[core] 共 ${pass} 项，失败 0 项`)
