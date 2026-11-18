/**
 * Run summary + "what to do next". Pure function shared by agent and MCP.
 *
 * Keeping this in one module avoids the classic bug where the MCP re-implements
 * summarize() with fewer fields and the calling AI loses preflight / deferred /
 * retried / drift / next.
 */
import { caseUrl, reportUrl } from './labels.mjs'

const SANDBOX_RULE =
  'Sandbox runs may self-correct with strict limits: only edit cases/primitives you pushed into your own workspace; ' +
  'only for agent_failed caused by text/selector drift (page-drift / no-baseline / unknown); ' +
  'probe the real page first, then re-push and re-run, at most maxFixRounds. ' +
  'A failed assertion ("不满足") is never "fixed" — report it. ' +
  'Escalate to a human: missing requirement info, irreversible actions, unmet data preconditions, ' +
  'still failing after the limit, or ambiguous expected behaviour.'

export function nextAdvice(o, maxFixRounds = 3) {
  if (o.preflight && !o.preflight.ok) {
    return 'Environment preflight failed, no case ran. Check the runner health, fix the environment, then retry once. If it still fails, hand the preflight.attempts text to a human.'
  }
  const notPassed = (o.cases || []).filter((x) => x.status !== 'passed')
  const kinds = new Set(notPassed.map((x) => x.drift?.kind || 'unknown'))
  const tips = []
  if (kinds.has('product')) tips.push('drift.kind=product: page matches baseline but assertion failed → report the evidence as a product issue')
  if (kinds.has('page-drift') || kinds.has('api-drift') || kinds.has('suspect-drift'))
    tips.push('drift.kind=page-drift/api-drift/suspect-drift: page or API likely changed → report drift.summary and suggestion, do not edit cases')
  if (kinds.has('env')) tips.push('drift.kind=env: runner/network problem → restart the runner and rerun those cases once')
  if (kinds.has('unknown') || kinds.has('no-baseline')) tips.push('drift.kind=unknown/no-baseline: fetch the case evidence and hand it to a human; do not rerun repeatedly')
  const common = 'Cases already auto-retried must not be rerun.' + (o.overlay ? ' ' + SANDBOX_RULE.replace('maxFixRounds', String(maxFixRounds)) : '')
  if (o.verdict === '冒烟通过') {
    const base = 'Report verdict and report URL to the user; name any retried cases (passed on retry); list deferred cases.'
    if (!notPassed.length) return `Done. ${base}`
    return `Suite passed (p0 all passed) but ${notPassed.length} non-p0 case(s) did not pass — do not say everything passed. ${base} List notPassed and handle by drift.kind: ${tips.join('; ')}. ${common}`
  }
  return `${o.verdict}. Failed cases were already auto-retried once. Handle notPassed by drift.kind: ${tips.join('; ')}. ${common}`
}

export function summarize(o, reportBase, maxFixRounds = 3) {
  const c = o.counts || {}
  const total = (o.cases || []).length
  return {
    runId: o.runId,
    verdict: o.verdict,
    branch: o.branch,
    layers: o.layers,
    allowMutation: o.allowMutation,
    total,
    passRate: total ? (((c.passed || 0) / total) * 100).toFixed(1) + '%' : 'n/a',
    counts: c,
    report: reportUrl(reportBase, o.runId),
    overlay: o.overlay ? { cases: o.overlay.cases, primitives: o.overlay.primitives, errors: o.overlay.errors, warnings: o.overlay.warnings } : undefined,
    preflight: o.preflight ? { ok: o.preflight.ok, attempts: o.preflight.attempts } : undefined,
    deferred: (o.deferred || []).map((d) => ({ id: d.id, reason: d.reason })),
    retried: o.retried || [],
    notPassed: (o.cases || [])
      .filter((x) => x.status !== 'passed')
      .map((x) => ({
        id: x.id, status: x.status, writes: !!x.writes,
        notes: (x.notes || '').slice(0, 600),
        url: caseUrl(reportBase, o.runId, x.id),
        drift: x.drift ? { kind: x.drift.kind, summary: x.drift.summary, suggestion: x.drift.suggestion } : undefined,
      })),
    next: nextAdvice(o, maxFixRounds),
  }
}
