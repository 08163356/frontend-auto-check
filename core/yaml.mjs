// Minimal YAML reader: mappings, sequences, scalars, folded blocks.
// Zero dependencies. Shared by validator and runner so both see identical data.

export function parseYaml(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const root = {}
  const stack = [{ indent: -1, node: root }]
  let i = 0

  const scalar = (raw) => {
    let v = String(raw).trim()
    if (v === '') return ''
    if (v === 'true') return true
    if (v === 'false') return false
    if (/^-?\d+$/.test(v)) return Number(v)
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    return v
  }

  const splitTop = (inner) => {
    let depth = 0
    let buf = ''
    const parts = []
    for (const ch of inner) {
      if (ch === '[' || ch === '{') depth += 1
      if (ch === ']' || ch === '}') depth -= 1
      if (ch === ',' && depth === 0) { parts.push(buf); buf = '' } else buf += ch
    }
    if (buf.trim()) parts.push(buf)
    return parts
  }

  const inlineSeq = (raw) => {
    const inner = raw.trim().slice(1, -1).trim()
    if (!inner) return []
    return splitTop(inner).map((x) => value(x))
  }

  const inlineMap = (raw) => {
    const inner = raw.trim().slice(1, -1).trim()
    const out = {}
    if (!inner) return out
    for (const p of splitTop(inner)) {
      const idx = p.indexOf(':')
      if (idx < 0) continue
      out[p.slice(0, idx).trim()] = value(p.slice(idx + 1))
    }
    return out
  }

  function value(raw) {
    const v = String(raw).trim()
    if (v.startsWith('[')) return inlineSeq(v)
    if (v.startsWith('{')) return inlineMap(v)
    return scalar(v)
  }

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || line.trim().startsWith('#')) { i += 1; continue }
    const indent = line.search(/\S/)
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop()
    const parent = stack[stack.length - 1].node
    const body = line.trim()

    if (body.startsWith('- ')) {
      const rest = body.slice(2)
      if (!Array.isArray(parent.__seq)) parent.__seq = []
      const colon = rest.indexOf(':')
      if (colon > 0 && !rest.startsWith('{') && !rest.startsWith('[')) {
        const obj = {}
        obj[rest.slice(0, colon).trim()] = value(rest.slice(colon + 1))
        parent.__seq.push(obj)
        stack.push({ indent, node: obj })
      } else parent.__seq.push(value(rest))
      i += 1
      continue
    }

    const colon = body.indexOf(':')
    if (colon < 0) { i += 1; continue }
    const key = body.slice(0, colon).trim()
    const raw = body.slice(colon + 1)
    const trimmed = raw.trim()

    if (trimmed === '>' || trimmed === '|') {
      const buf = []
      let j = i + 1
      while (j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent)) {
        buf.push(lines[j].trim()); j += 1
      }
      parent[key] = buf.join(' ').trim()
      i = j
      continue
    }
    if (trimmed === '') {
      const child = {}
      parent[key] = child
      stack.push({ indent, node: child })
      i += 1
      continue
    }
    parent[key] = value(raw)
    i += 1
  }

  const normalize = (node) => {
    if (Array.isArray(node)) return node.map(normalize)
    if (node && typeof node === 'object') {
      if (Array.isArray(node.__seq)) return node.__seq.map(normalize)
      const out = {}
      for (const [k, v] of Object.entries(node)) out[k] = normalize(v)
      return out
    }
    return node
  }
  return normalize(root)
}
