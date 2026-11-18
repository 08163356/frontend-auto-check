#!/usr/bin/env node
/**
 * Scaffold a new project from project.yaml.
 *
 *   node bin/init.mjs --out ../my-app-check --name my-app --suite "回归测试" --adapter playwright
 *
 * This generates a self-contained project directory that references the kit's
 * core through a relative path (or copies it with --copy-core for full independence).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
      out[k] = v
    } else out._.push(a)
  }
  return out
}

const a = parseArgs(process.argv.slice(2))
const out = path.resolve(a.out || a._[0] || './my-check-project')
const name = String(a.name || path.basename(out))
const suite = String(a.suite || '冒烟测试')
const adapterKind = String(a.adapter || 'demo')
if (fs.existsSync(out) && fs.readdirSync(out).length && !a.force) {
  console.error(`目标目录非空：${out}（加 --force 覆盖写入，已存在文件不会被删除）`)
  process.exit(2)
}
fs.mkdirSync(out, { recursive: true })
const write = (rel, s) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f) || a.force) fs.writeFileSync(f, s, 'utf8') }

const kitRel = path.relative(out, KIT).replaceAll('\\', '/') || '.'
const copyCore = !!a['copy-core']

if (copyCore) {
  const src = path.join(KIT, 'core')
  fs.cpSync(src, path.join(out, 'core'), { recursive: true })
  fs.cpSync(path.join(KIT, 'mcp'), path.join(out, 'mcp'), { recursive: true })
}

const importFrom = copyCore ? './core' : `${kitRel}/core`
const mcpFrom = copyCore ? './mcp' : `${kitRel}/mcp`

write('project.yaml', `# ${name} — frontend-auto-check configuration
# Put real addresses/tokens into project.local.yaml (gitignored) or FAC_* env vars.
project:
  name: ${name}
  suiteName: ${suite}
  adapter: ./adapters/${adapterKind}/adapter.mjs
  moduleRules:
    - { match: "login|auth", module: 登录 }
    - { match: "list|search", module: 列表 }
    - { match: "checkout|pay", module: 结算 }

runtime:
  root: ./runtime

report:
  base: http://localhost:9090
  port: 9090
  host: 127.0.0.1

agent:
  url: http://localhost:9091
  port: 9091
  host: 127.0.0.1

mcp:
  port: 9092
  host: 127.0.0.1
  toolPrefix: fac_

target:
  baseUrl: http://localhost:8080
  branch: main
  layerDefault: L0,L1
  layerDefaultFull: L0,L1,L2

git:
  remote: ''
  branch: main
`)

write('.gitignore', 'runtime/\nproject.local.yaml\n.env\n*.token\nnode_modules/\n')
write('package.json', JSON.stringify({ name: `${name}-check`, private: true, type: 'module', scripts: {
  demo: `node ${copyCore ? './bin/local.mjs' : `${kitRel}/bin/local.mjs`} --root .`,
  serve: `node ${copyCore ? './bin/serve.mjs' : `${kitRel}/bin/serve.mjs`} --root .`,
  test: `node ${kitRel}/tests/selftest-all.mjs --root .`,
} }, null, 2) + '\n')

if (copyCore) {
  fs.cpSync(path.join(KIT, 'bin'), path.join(out, 'bin'), { recursive: true })
}

const adapterDoc = adapterKind === 'playwright'
  ? `// Playwright adapter stub. Install playwright in YOUR project, then implement primitives.
// The kit itself has zero dependencies; this file is the only place that needs a browser.
//
// Implement: async open(ctx) / async close(ctx), primitives{...}, assertions{...}, knownEnums().
// Read target.baseUrl, identity.header and every environment value from ctx.config.
// Return { ok, ... } from primitives and { pass, evidence, desc } from assertions.
export default {
  id: 'playwright-stub',
  primitives: {
    'open-page': async (ctx) => ({ ok: true, message: 'TODO: drive your real page here', url: ctx.config.target.baseUrl }),
  },
  assertions: {
    'result-ok': async (_ctx, args, st) => ({ pass: !!st.stepResults[args.step]?.ok, evidence: 'TODO: real assertion', desc: args.desc || '' }),
  },
  knownEnums: () => ({}),
}
`
  : `/**
 * Replace this adapter with one that drives your application.
 * Contract: docs/03-迁移与接入手册.md
 */
export default {
  id: '${name}',
  primitives: {
    'open-page': async () => ({ ok: true, message: 'TODO: implement' }),
  },
  assertions: {
    'result-ok': async (_ctx, args, st) => ({ pass: !!st.stepResults[args.step]?.ok, evidence: 'TODO: implement', desc: args.desc || '' }),
  },
  knownEnums: () => ({}),
}
`
if (adapterKind === 'demo') {
  // Copy the complete, zero-dependency demo adapter so the generated project
  // runs the full loop out of the box. Other adapter kinds get a stub to fill in.
  const to = path.join(out, 'adapters/demo/adapter.mjs')
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.mkdirSync(path.join(out, 'schema'), { recursive: true })
  fs.copyFileSync(path.join(KIT, 'adapters/demo/adapter.mjs'), to)
  fs.copyFileSync(path.join(KIT, 'schema/primitives.json'), path.join(out, 'schema/primitives.json'))
  fs.copyFileSync(path.join(KIT, 'schema/assertions.json'), path.join(out, 'schema/assertions.json'))
  fs.copyFileSync(path.join(KIT, 'schema/case.schema.json'), path.join(out, 'schema/case.schema.json'))
} else {
  write(`adapters/${adapterKind}/adapter.mjs`, adapterDoc)
}

write('cases/L0/01-smoke.yaml', `id: ${name.replace(/[^a-z0-9]/gi, '-').toLowerCase()}-up
title: 站点：页面可打开
module: 站点
author: ${name}-team
layer: L0
priority: p0
automation: auto
writes: false
covers: [AC-1]
steps:
  - id: open
    use: open-page
    with: { }
assert:
  - type: result-ok
    step: open
    desc: 页面成功打开
`)

write('README.md', `# ${name} — 自动化验收

基于 [frontend-auto-check](${copyCore ? '（core 已复制到本项目）' : kitRel}) 的需求自闭环。

## 本地跑（不需要任何服务器）
\`\`\`bash
npm run demo
\`\`\`

## 独立部署
\`\`\`bash
npm run serve
\`\`\`

## 接入步骤
1. 实现 \`adapters/${adapterKind}/adapter.mjs\`：把 \`primitives\` / \`assertions\` 换成你项目的真实操作与断言。
2. 在 \`cases/\` 下写用例，每条带 \`module\` / \`author\` / \`covers\`。
3. 把真实地址放进 \`project.local.yaml\`（已被 gitignore）或 \`FAC_*\` 环境变量。
4. IDE 里配 MCP：\`node ${mcpFrom}/server.mjs --root .\`（stdio，本地模式，零配置可用）。

详见套件里的 \`docs/03-迁移与接入手册.md\`。
`)

console.log('created: ' + out)
console.log('  project.yaml, .gitignore, package.json, README.md')
console.log(`  adapters/${adapterKind}/adapter.mjs, cases/L0/01-smoke.yaml`)
console.log(copyCore ? '  core/ + mcp/ + bin/ (copied, fully standalone)' : `  core referenced from ${kitRel} (shared, upgrade by pulling the kit)`)
console.log('\nnext: cd ' + out + ' && node ' + (copyCore ? './bin/local.mjs' : `${kitRel}/bin/local.mjs`) + ' demo')
