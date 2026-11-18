/**
 * Acceptance aggregation: turn one run's case results into per-criterion verdicts.
 *
 * A case declares `covers: [AC-1]`. For each AC:
 *   满足   all covering cases passed (retries noted in the reason)
 *   不满足 at least one covering case failed (assertion did not hold = product issue)
 *   待确认 no case covers it, or a covering case is blocked / agent_failed /
 *          blocked_upstream / deferred (the test could not conclude)
 *
 * Every item carries a deep link: <reportBase>/<runId>/report.html#case-<caseId>.
 * The report template renders <article id="case-<id>">.
 *
 * Pure function. Shared by the agent and MCP so the two can never disagree.
 */
import { caseUrl, reportUrl } from './labels.mjs'

const STATUS_CN = { passed: '通过', failed: '产品失败', blocked: '受阻', agent_failed: 'Agent 失败', blocked_upstream: '上游受阻' }

function firstNg(c) {
  const ng = (c.assertResults || []).find((a) => a && a.pass === false)
  if (!ng) return ''
  return `${ng.desc || ng.type}${ng.evidence ? '：' + String(ng.evidence).slice(0, 200) : ''}`
}

/** AC ids found in this run's cases (used when no explicit acceptance list is given). */
export function collectAcIds(cases) {
  const ids = new Set()
  for (const c of cases || []) for (const a of c.covers || []) ids.add(String(a))
  return [...ids].sort((a, b) => Number(String(a).replace(/^\D+/, '')) - Number(String(b).replace(/^\D+/, '')))
}

/**
 * @param {object} run         observations object: { runId, cases, deferred, verdict }
 * @param {Array}  acceptance  [{ id:'AC-1', desc }]; optional
 * @param {string} reportBase  e.g. http://localhost:9090
 */
export function computeAcceptance(run, acceptance, reportBase) {
  const runId = run.runId
  const cases = run.cases || []
  const deferred = run.deferred || []
  const report = reportUrl(reportBase, runId)
  const acList = (Array.isArray(acceptance) && acceptance.length ? acceptance : collectAcIds(cases).map((id) => ({ id, desc: '' })))
    .map((a) => typeof a === 'string' ? { id: a, desc: '' } : { id: String(a.id), desc: String(a.desc || a.description || '') })

  const items = acList.map((ac) => {
    const covering = cases.filter((c) => (c.covers || []).includes(ac.id))
    const held = deferred.filter((d) => (d.covers || []).includes(ac.id))
    const base = { id: ac.id, desc: ac.desc }
    if (!covering.length) {
      return {
        ...base, status: '待确认', cases: [], url: report,
        reason: held.length
          ? `covering cases were deferred this run: ${held.map((d) => `${d.id} (${d.reason})`).join('; ')}`
          : 'no case covers this criterion: add a case with covers, or confirm manually',
      }
    }
    const failed = covering.filter((c) => c.status === 'failed')
    const pending = covering.filter((c) => c.status !== 'passed' && c.status !== 'failed')
    const key = failed[0] || pending[0] || covering[0]
    const status = failed.length ? '不满足' : pending.length ? '待确认' : '满足'
    let reason
    if (failed.length) reason = `${key.id} assertion did not hold: ${firstNg(key) || String(key.notes || '').slice(0, 200)}`
    else if (pending.length) reason = `${key.id} ${STATUS_CN[key.status] || key.status}, no conclusion: ${String(key.notes || '').slice(0, 200)}`
    else {
      const retried = covering.filter((c) => c.retry)
      reason = `all ${covering.length} covering case(s) passed${retried.length ? ` (${retried.map((c) => c.id).join(', ')} passed on retry)` : ''}`
    }
    return {
      ...base, status, url: caseUrl(reportBase, runId, key.id), reason,
      cases: covering.map((c) => ({ id: c.id, title: c.title, status: STATUS_CN[c.status] || c.status, url: caseUrl(reportBase, runId, c.id) })),
    }
  })

  const count = (s) => items.filter((i) => i.status === s).length
  const summary = { 满足: count('满足'), 不满足: count('不满足'), 待确认: count('待确认') }
  const uncovered = cases.filter((c) => !(c.covers || []).length).map((c) => c.id)
  const next = !items.length
    ? 'No case declares covers; add covers: [AC-1] or pass an acceptance list.'
    : `满足 ${summary.满足} / 不满足 ${summary.不满足} / 待确认 ${summary.待确认}. Send each item's status, reason and url to the user verbatim.` +
      (summary.不满足 ? ' "不满足" means an assertion failed: report it as a product issue, never weaken the assertion to make it pass.' : '') +
      (summary.待确认 ? ' "待确认" means the test could not conclude: follow reason, never call it satisfied.' : '')
  return { runId, verdict: run.verdict, report, summary, items, uncoveredCases: uncovered, next }
}
