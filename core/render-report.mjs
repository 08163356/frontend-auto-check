/**
 * Self-contained HTML report. No external assets, no vendor libraries.
 * Keeps the <article id="case-<id>"> deep-link anchors that acceptance URLs point to.
 */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const VERDICT = { passed: '通过', failed: '产品失败', blocked: '受阻', agent_failed: 'Agent 失败', blocked_upstream: '上游受阻' }

export function renderReport(run, cfg) {
  const cases = run.cases || []
  const rows = cases.map((item) => {
    const asserts = (item.assertResults || []).map((a) => `<tr><th>${a.pass ? 'OK' : 'NG'}</th><td>${esc(a.desc)} → ${esc(a.evidence)}</td></tr>`).join('')
    return `<article class="case ${esc(item.status)}" id="case-${esc(item.id)}">
  <header><div><p class="kicker">${esc(item.id)}</p><h2>${esc(item.title)}</h2></div>
  <span class="badge">${esc(VERDICT[item.status] || item.status)}</span></header>
  <table class="detail">
    <tr><th>模块</th><td>${esc(item.module || '-')}</td></tr>
    <tr><th>开发</th><td>${esc(item.author || '-')}${item.contributors?.length ? '（修改：' + esc(item.contributors.join(', ')) + '）' : ''}</td></tr>
    <tr><th>页面</th><td>${esc(item.finalUrl || '-')}</td></tr>
    <tr><th>层级</th><td>${esc(item.layer)} · ${esc(item.priority)}</td></tr>
    <tr><th>覆盖</th><td>${esc((item.covers || []).join(', ') || '-')}</td></tr>
    <tr><th>步骤</th><td>${esc((item.steps || []).join(' → ') || '-')}</td></tr>
    <tr><th>期望</th><td>${esc((item.expect || []).join('；') || '-')}</td></tr>
    <tr><th>证据</th><td>${esc((item.evidence || []).join('；') || item.notes || '-')}</td></tr>
    ${item.notes ? `<tr><th>说明</th><td>${esc(item.notes)}</td></tr>` : ''}
    ${asserts}
  </table>
</article>`
  }).join('\n')

  const groups = new Map()
  for (const c of cases) {
    const name = c.module || '其他'
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(c)
  }
  const toc = [...groups.entries()].map(([name, cs]) =>
    `<section><h3>${esc(name)}</h3>${cs.map((c) => `<a href="#case-${esc(c.id)}">${esc(VERDICT[c.status] || c.status)} · ${esc(c.id)}</a>`).join('<br>')}</section>`).join('')

  const c = run.counts || {}
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(run.runLabel || run.runId)} — 验收报告</title>
<style>
body{margin:0;font:16px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#17211c;background:#f4f7f5}
main{max-width:980px;margin:32px auto;padding:0 20px}
h1{font-size:28px}h2{font-size:19px;margin:0}
.case{background:#fff;border-radius:12px;padding:18px;margin:14px 0;border-left:5px solid #9aa}
.case.passed{border-color:#2e9e6b}.case.failed{border-color:#c2412d}.case.agent_failed,.case.blocked{border-color:#d19a20}
header{display:flex;justify-content:space-between;align-items:center;gap:12px}
.kicker{font:12px monospace;color:#6b7a72;margin:0 0 4px}
.badge{background:#eef3f0;border-radius:999px;padding:4px 12px;font-size:13px;white-space:nowrap}
table.detail{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #edf1ee;vertical-align:top;font-size:14px}
th{color:#5b6b63;width:80px;white-space:nowrap}
nav{background:#fff;border-radius:12px;padding:16px;margin:16px 0}nav a{color:#14332c;text-decoration:none;font-size:14px}
.summary{display:flex;gap:12px;flex-wrap:wrap}.summary b{background:#fff;border-radius:10px;padding:10px 16px;display:block}
</style>
<main>
<h1>${esc(run.runLabel || run.runId)}</h1>
<p>轮次 <code>${esc(run.runId)}</code> · ${esc(run.startedAt)} → ${esc(run.finishedAt)} · 结论 <b>${esc(run.verdict)}</b></p>
<div class="summary">
  <b>通过 ${c.passed || 0}</b><b>产品失败 ${c.failed || 0}</b><b>受阻 ${c.blocked || 0}</b><b>Agent 失败 ${c.agent_failed || 0}</b><b>上游受阻 ${c.blocked_upstream || 0}</b>
</div>
${run.deferred?.length ? `<p>暂缓 ${run.deferred.length} 条：${esc(run.deferred.map((d) => `${d.id}（${d.reason}）`).join('；'))}</p>` : ''}
<nav><h3>按模块定位</h3>${toc || '<p>没有用例</p>'}</nav>
${rows || '<p>本轮没有执行用例</p>'}
</main></html>`
}
