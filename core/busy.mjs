/**
 * "Who is using the runner, how long until it is free" — pure functions.
 *
 * No queueing: the caller is told who holds the machine, what they run, elapsed time,
 * estimated remaining minutes (median of comparable past runs + current progress) and
 * a suggested retry time. Experience values are configurable (cfg.busy).
 */
export function classify(params = {}) {
  if (params.featureModule || params.session) return 'sandbox'
  if (params.only) return 'only'
  return /L2/i.test(String(params.layer || '')) ? 'full' : 'readonly'
}

export function parseProgress(text = '') {
  let planned = 0, started = 0, ended = 0
  for (const l of String(text).split(/\r?\n/)) {
    const m = l.match(/^PLAN (\d+) 条|^PLAN (\d+) cases/)
    if (m) planned = Number(m[1] || m[2])
    else if (/^START /.test(l)) started++
    else if (/^\s{2}(passed|failed|blocked|agent_failed|blocked_upstream)\s/.test(l)) ended++
  }
  return { planned, started, ended }
}

const median = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x) && x > 0).sort((p, q) => p - q)
  if (!a.length) return null
  const mid = Math.floor(a.length / 2)
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

/** kind: sandbox | readonly | full | only | probe. history: [{kind,total,durationMs}] */
export function historyEstimateMs(history = [], kind, total) {
  const same = history.filter((h) => h.kind === kind && h.durationMs > 0)
  if (!same.length) return { ms: null, samples: 0 }
  const near = total ? same.filter((h) => h.total && Math.abs(h.total - total) <= Math.max(2, total * 0.3)) : []
  const pick = near.length ? near : same
  if (!near.length && total) {
    const perCase = median(pick.filter((h) => h.total).map((h) => h.durationMs / h.total))
    if (perCase) return { ms: perCase * total, samples: pick.length, scaled: true }
  }
  return { ms: median(pick.map((h) => h.durationMs)), samples: pick.length }
}

const fmtClock = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
const pad2 = (n) => String(n).padStart(2, '0')
const KIND_TEXT = { sandbox: 'feature cases', readonly: 'readonly L0+L1', full: 'full L0+L1+L2', only: 'selected cases', probe: 'page probe' }

export function estimateBusy({ holder, progress = null, history = [], now = new Date(), fallback = {} } = {}) {
  const F = { sandbox: 3, readonly: 10, full: 40, only: 5, probe: 2, ...fallback }
  const startedAt = new Date(holder.startedAt)
  const elapsedMs = Math.max(0, now - startedAt)
  const elapsedMin = Math.round(elapsedMs / 60000)
  const runKind = holder.kind === 'probe' ? 'probe' : classify(holder.params)
  const total = progress?.planned || 0
  const done = progress?.ended || 0

  const basis = []
  const hist = runKind === 'probe' ? { ms: null, samples: 0 } : historyEstimateMs(history, runKind, total)
  if (hist.ms) basis.push(`${hist.samples} comparable past runs, median ~${Math.round(hist.ms / 60000)} min${hist.scaled ? ' (scaled by case count)' : ''}`)

  let extrapMs = null
  if (total > 0 && done > 0 && elapsedMs > 0) {
    extrapMs = (elapsedMs / done) * total
    basis.push(`progress ${done}/${total} extrapolates to ~${Math.round(extrapMs / 60000)} min`)
  }

  let totalMs
  if (hist.ms && extrapMs) {
    const w = Math.min(0.8, done / total)
    totalMs = hist.ms * (1 - w) + extrapMs * w
  } else totalMs = hist.ms || extrapMs
  if (!totalMs) {
    totalMs = F[runKind] * 60000
    basis.push(`no comparable history, using configured default ${F[runKind]} min`)
  }

  const remainMs = Math.max(totalMs - elapsedMs, 2 * 60000)
  const etaMin = Math.ceil(remainMs / 60000)
  const retryAt = new Date(now.getTime() + remainMs + 60000)
  const p = holder.params || {}
  const scope = p.featureModule
    ? `feature module "${p.featureModule}"`
    : p.subModule
      ? `submodule "${p.subModule}"`
      : p.module
        ? `module "${p.module}"`
        : 'the main suite'
  const what = holder.kind === 'probe' ? `page probe ${holder.script || ''}`.trim() : `${KIND_TEXT[runKind]} of ${scope}`
  const prog = total ? `, progress ${done}/${total}` : ''
  const overdue = totalMs < elapsedMs ? ' (slower than usual: a case may be retrying or stuck)' : ''

  return {
    busy: true,
    holder: {
      kind: holder.kind, user: holder.user || '', what,
      runId: holder.runId, probeId: holder.probeId,
      session: p.session, module: p.module || '', subModule: p.subModule || '', featureModule: p.featureModule || '',
      startedAt: holder.startedAt, elapsedMin, progress: total ? `${done}/${total}` : undefined,
    },
    etaMin,
    retryAfter: retryAt.toISOString(),
    retryAfterLocal: fmtClock(retryAt),
    basis: basis.join('; '),
    message: `Runner occupied: ${holder.user || 'someone'} is running ${what} (${elapsedMin} min${prog}), about ${etaMin} min remaining${overdue}. Try again around ${fmtClock(retryAt)}. Only one run or one probe at a time; nothing is queued.`,
    next: 'Show message to the user verbatim, retry after retryAfter; do not poll aggressively and do not kill someone else\'s run.' +
      (holder.runId ? ` Check progress with run_progress(runId=${holder.runId}).` : ''),
  }
}
