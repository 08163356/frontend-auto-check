/**
 * Demo adapter: a complete, deterministic target with ZERO external dependencies.
 *
 * It simulates a tiny application (a list with a text filter) entirely in memory.
 * This proves the whole kit runs on any laptop with just Node.js — no browser,
 * no runner host, no credentials, no network.
 *
 * A real project replaces this file with an adapter that drives Playwright / HTTP /
 * its own SDK. See adapters/ADAPTER.md for the contract.
 */
let store = null

const state = () => {
  if (!store) store = { items: ['alpha', 'beta', 'gamma', 'delta'], filter: '', rendered: false, visits: 0 }
  return store
}

const primitives = {
  'open-page': async (_ctx, args) => {
    const s = state()
    s.rendered = true
    s.visits += 1
    s.filter = ''
    return { ok: true, message: `page ${args.page || 'demo'} opened`, url: 'demo://page', items: [...s.items], visits: s.visits }
  },
  'set-filter': async (_ctx, args) => {
    const s = state()
    if (!s.rendered) return { ok: false, reason: 'page is not rendered yet; call open-page first' }
    s.filter = String(args.value ?? '')
    const needle = s.filter.toLowerCase()
    const rows = needle ? s.items.filter((x) => x.toLowerCase().includes(needle)) : [...s.items]
    return { ok: true, message: `filter="${s.filter}"`, rows, count: rows.length, empty: rows.length === 0 }
  },
  'read-list': async () => {
    const s = state()
    const needle = s.filter.toLowerCase()
    const rows = needle ? s.items.filter((x) => x.toLowerCase().includes(needle)) : [...s.items]
    return { ok: true, rows, count: rows.length, empty: rows.length === 0, rendered: s.rendered }
  },
  'select-item': async (_ctx, args) => ({ ok: true, selected: String(args.name || ''), message: `selected ${args.name || ''}` }),
  'click-noop': async () => ({ ok: true, message: 'clicked' }),
}

const assertions = {
  'result-ok': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    return { pass: !!r && r.ok !== false, evidence: r ? `step ${args.step} ok=${r.ok !== false}` : 'step result missing', desc: args.desc || 'step completed' }
  },
  'count-equals': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    const actual = r?.count
    return { pass: Number(actual) === Number(args.expect), evidence: `count=${actual}, expect=${args.expect}`, desc: args.desc || 'row count equals expected' }
  },
  'value-equals': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    const field = args.field || 'message'
    const actual = r?.[field]
    return { pass: String(actual) === String(args.expect), evidence: `${field}="${actual}", expect="${args.expect}"`, desc: args.desc || 'value equals expected' }
  },
  'set-equals': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    const rows = Array.isArray(r?.rows) ? r.rows.join(',') : ''
    const expect = Array.isArray(args.expect) ? args.expect.join(',') : String(args.expect ?? '')
    return { pass: rows === expect, evidence: `rows=[${rows}], expect=[${expect}]`, desc: args.desc || 'row set equals expected' }
  },
  'empty-state-visible': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    return { pass: !!r?.rendered && r?.empty === true, evidence: `rendered=${r?.rendered}, empty=${r?.empty}`, desc: args.desc || 'explicit empty state after readiness' }
  },
  'text-visible': async (_ctx, args, st) => {
    const r = st.stepResults[args.step]
    const hay = JSON.stringify(r || {})
    return { pass: hay.includes(String(args.text)), evidence: `searched "${args.text}" in ${hay.slice(0, 120)}`, desc: args.desc || 'text is visible' }
  },
}

const adapter = {
  id: 'demo',
  description: 'in-memory demo target; replace with your own adapter for a real application',
  primitives,
  assertions,
  knownEnums: () => ({ pages: ['demo'], items: ['alpha', 'beta', 'gamma', 'delta'] }),
  async open() { store = { items: ['alpha', 'beta', 'gamma', 'delta'], filter: '', rendered: false, visits: 0 } },
  async close() { /* keep state for assertions; reset on next open */ },
}

export default adapter
