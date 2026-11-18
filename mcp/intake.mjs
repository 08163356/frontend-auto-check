/**
 * Requirement intake: raw material → structured acceptance criteria → case skeleton → self-check.
 *
 * The LLM lives on the caller's side (their AI). This kit never calls an external model
 * and never uploads page content anywhere. It only:
 *   - extracts AC-1..n from a document's acceptance section (deterministic parser),
 *   - emits a YAML skeleton with module / author / covers filled in,
 *   - checks the draft against the adapter's primitive & assertion registries,
 *   - returns the "traps" that historically produced false-positive cases.
 *
 * Business enumerations (button labels, menu names, ...) are supplied by the adapter
 * via knownEnums(); the core never hardcodes any product text.
 */
import { parseYaml } from '../core/yaml.mjs'
import { safeLabel } from '../core/labels.mjs'

export function normalizeAcceptance(input, material = '') {
  if (Array.isArray(input) && input.length) {
    return input.map((x, i) => typeof x === 'string'
      ? { id: `AC-${i + 1}`, desc: x }
      : { id: String(x.id || `AC-${i + 1}`), desc: String(x.desc || x.description || ''), ...(x.entry ? { entry: x.entry } : {}), ...(x.observable ? { observable: x.observable } : {}), ...(x.writes !== undefined ? { writes: !!x.writes } : {}) })
  }
  const text = String(material || '')
  const out = []
  const section = text.split(/\r?\n/).reduce((acc, l) => {
    if (/^#{1,4}\s*.*(验收|acceptance|criteria)/i.test(l)) { acc.on = true; return acc }
    if (acc.on && /^#{1,4}\s+/.test(l)) acc.on = false
    if (acc.on) acc.lines.push(l)
    return acc
  }, { on: false, lines: [] })
  const source = section.lines.length ? section.lines : text.split(/\r?\n/)
  for (const l of source) {
    const m = l.match(/^\s*(?:[-*]\s+|\d+[.)、]\s*|AC-\d+[:.：]?\s*)(.+?)\s*$/i)
    if (m && m[1] && !/^(背景|其他|说明|备注)/.test(m[1]) && m[1].length > 3) out.push({ id: `AC-${out.length + 1}`, desc: m[1].trim() })
  }
  return out
}

export function intakeTools({ cfg, adapter }) {
  const enums = () => (typeof adapter?.knownEnums === 'function' ? adapter.knownEnums() : (adapter?.knownEnums || []))
  const primIds = () => Object.keys(adapter?.primitives || {})
  const assertTypes = () => Object.keys(adapter?.assertions || {})

  const tools = [
    {
      name: 'feature_intake',
      description:
        '【Step 1】Turn a requirement document / MR description into structured acceptance criteria AC-1..n. ' +
        'Returns { acceptance, missing, next }. If missing is non-empty, ask the human those questions first — never invent.',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: 'short feature name' },
          material: { type: 'string', description: 'full requirement document text' },
          acceptance: { type: 'array', items: { type: 'object' }, description: 'optional pre-extracted criteria' },
          entry: { type: 'string' }, observable: { type: 'string' }, writes: { type: 'boolean' },
        },
        required: ['feature'],
      },
      handler: ({ feature, material = '', acceptance, entry, observable, writes }) => {
        const ac = normalizeAcceptance(acceptance, material)
        const missing = []
        if (!feature) missing.push('feature name')
        if (!ac.length) missing.push('at least one acceptance criterion')
        if (!entry) missing.push('the entry point (where a user starts)')
        if (!observable) missing.push('the observable outcome (what proves it worked)')
        return {
          feature, acceptance: ac,
          missing,
          writes: !!writes,
          knownEnums: enums(),
          下一步: missing.length
            ? `Ask the human: ${missing.join('; ')}. Do not invent these.`
            : 'For each AC call case_scaffold with covers=[AC-x], fill every TODO with evidence from probe(), then case_selfcheck.',
        }
      },
    },
    {
      name: 'case_scaffold',
      description:
        '【Step 2】Generate a case YAML skeleton with module / author / covers already set. ' +
        'Every TODO must be filled from a real probe result, never guessed. Write operations default to automation: hold.',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string' }, entry: { type: 'string' }, observable: { type: 'string' },
          layer: { type: 'string', description: 'L0 / L1 / L2, default L1' },
          writes: { type: 'boolean' }, covers: { type: 'array', items: { type: 'string' } },
          module: { type: 'string' }, author: { type: 'string' },
        },
        required: ['feature'],
      },
      handler: ({ feature, entry = 'TODO', observable = 'TODO', layer = 'L1', writes = false, covers = [], module, author }) => {
        const slug = safeLabel(feature, 32).toLowerCase()
        const cov = (Array.isArray(covers) ? covers : []).filter((x) => /^AC-\d+$/.test(String(x)))
        const moduleLine = `module: ${safeLabel(module || feature, 24)}`
        const authorLine = author ? `author: ${safeLabel(author, 24)}` : '# author: <your-id>   workspace_push fills this automatically'
        const draft = `id: ${slug}-case
title: ${feature}：${observable}
${moduleLine}
${authorLine}
layer: ${layer}
priority: ${layer === 'L0' || layer === 'L2' ? 'p0' : 'p1'}
automation: ${writes ? 'hold' : 'auto'}
${writes ? 'holdReason: 写操作，人工确认数据前提后再放开\n' : ''}writes: ${!!writes}
covers: [${cov.join(', ')}]
steps:
  - id: TODO_step
    use: TODO_primitive
    with: { }
assert:
  - type: TODO_assertion
    desc: ${observable}
`
        return {
          草稿: draft,
          建议路径: `cases/${layer}/${slug}-case.yaml`,
          可用原语: primIds(), 可用断言: assertTypes(), 已验证过的枚举文案: enums(),
          必须先探测的点: [
            'any button / menu / tab label — use probe() with the adapter primitive',
            'whether an action changes the collection (often it does not) — probe and compare',
            'the difference between a dialog-level and a row-level control',
          ],
          下一步:
            'Fill every TODO from a real probe() result. Then case_selfcheck. ' +
            'Boundary cases are required by boundary_policy from modules(): empty input, special/long text, empty-result state, limits, permissions, last page. ' +
            'Then workspace_push with feature/module/author, run_go(user, session), acceptance.',
        }
      },
    },
    {
      name: 'case_selfcheck',
      description:
        '【Step 3】Check a case draft for problems validation cannot see: unregistered primitives/assertions, ' +
        'TODO left behind, "assert something absent" without a readiness wait, TODO in descriptions. ' +
        'Pass primitiveCode for workspace-local primitives so they are recognised.',
      inputSchema: {
        type: 'object',
        properties: {
          yaml: { type: 'string' }, primitiveCode: { type: 'array', items: { type: 'string' } },
        },
        required: ['yaml'],
      },
      handler: ({ yaml, primitiveCode = [] }) => {
        const findings = []
        const text = String(yaml || '')
        let c
        try { c = parseYaml(text) } catch (e) { return { errors: [e.message], findings: [{ level: 'error', id: 'yaml-parse', msg: e.message }] } }
        const extra = new Set()
        for (const code of primitiveCode || []) {
          for (const m of String(code).matchAll(/\bid\s*:\s*['"]([\w.-]+)['"]/g)) extra.add(m[1])
        }
        const known = new Set([...primIds(), ...extra])
        for (const s of [...(c.steps || []), ...(c.fixture?.setup || []), ...(c.fixture?.teardown || [])]) {
          if (!s?.use) findings.push({ level: 'error', id: 'missing-use', msg: 'a step has no `use`' })
          else if (!known.has(s.use)) findings.push({ level: 'error', id: 'unknown-primitive', msg: `primitive "${s.use}" is not registered. If it is a workspace custom primitive, pass primitiveCode.` })
        }
        const asserts = new Set(assertTypes())
        for (const a of c.assert || []) {
          if (!a?.type) findings.push({ level: 'error', id: 'missing-assert-type', msg: 'an assertion has no `type`' })
          else if (!asserts.has(a.type)) findings.push({ level: 'error', id: 'unknown-assertion', msg: `assertion "${a.type}" is not registered` })
        }
        if (/TODO/.test(text)) findings.push({ level: 'error', id: 'todo-left', msg: 'TODO remains — fill it from a real probe result' })
        if (!c.module) findings.push({ level: 'warning', id: 'no-module', msg: 'case has no module; workspace_push will add one' })
        if (!c.covers) findings.push({ level: 'warning', id: 'no-covers', msg: 'case has no covers; acceptance cannot map it to a criterion' })
        const errors = findings.filter((f) => f.level === 'error')
        return { errors: errors.map((f) => f.msg), findings, sandboxPrimitives: [...extra], ok: !errors.length }
      },
    },
    {
      name: 'case_traps',
      description: 'List the traps that historically produced false-positive automation cases. Read before writing a case.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => ({
        traps: [
          'Asserting "element is absent" before the page is ready → false pass. Always wait for a readiness signal first.',
          'Asserting a transient intermediate state instead of the final state.',
          'Assuming a collection changes when it does not (e.g. a filter that matches everything).',
          'Comparing numbers/booleans as strings — normalize with String() in the adapter primitive.',
          'Confusing dialog-level buttons with row-level buttons revealed after expanding a row.',
          'Guessing labels/menus instead of probing them; product text is owned by the adapter knownEnums().',
          'Weakening an assertion to make a failing case pass. A failed assertion is a product issue.',
        ],
        下一步: 'Use probe() to confirm every selector and label before writing it into a case.',
      }),
    },
  ]
  return tools
}
