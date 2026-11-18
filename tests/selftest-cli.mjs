/** Real entry points: stdio MCP, bin/serve.mjs, bin/init.mjs. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0
const ta = async (name, fn) => { try { await fn(); console.log('  OK   ' + name); pass++ } catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); throw e } }

function stdioRpc(lines, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(KIT, 'mcp/server.mjs')], { cwd: KIT, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    for (const l of lines) child.stdin.write(JSON.stringify(l) + '\n')
    child.stdin.end()
    let settled = false
    const done = () => { if (settled) return; settled = true; try { child.kill() } catch {}; resolve({ out, err }) }
    child.on('close', done)
    setTimeout(done, timeoutMs)
  })
}

await ta('stdio MCP initialize / tools/list / tools/call', async () => {
  const r = await stdioRpc([
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fac_mode', arguments: {} } },
  ])
  const lines = r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  assert.equal(lines.length, 3, 'stdout=' + r.out + ' stderr=' + r.err)
  assert.equal(lines[0].result.serverInfo.name, 'frontend-auto-check')
  assert.ok(lines[1].result.tools.length >= 20)
  assert.equal(JSON.parse(lines[2].result.content[0].text).mode, 'local')
})

await ta('bin/serve.mjs starts report + agent on localhost', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-serve-'))
  const env = {
    ...process.env, FAC_HOME: tmp, FAC_ROOT: KIT,
    FAC_REPORT_PORT: '19090', FAC_AGENT_PORT: '19091',
    FAC_REPORT_BASE: 'http://localhost:19090', FAC_AGENT_URL: 'http://127.0.0.1:19091',
  }
  const child = spawn(process.execPath, [path.join(KIT, 'bin/serve.mjs')], { cwd: KIT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stderr.on('data', (c) => (err += c))
  try {
    let ok = false
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 200))
      try { const p = await fetch('http://127.0.0.1:19091/ping'); if (p.ok) { ok = true; break } } catch {}
    }
    assert.ok(ok, 'agent did not start: ' + err.slice(-300))
    const h = await fetch('http://127.0.0.1:19091/health').then((x) => x.json())
    assert.equal(h.ok, true)
    assert.equal(h.busy, null)
    const idx = await fetch('http://127.0.0.1:19090/').then((x) => x.text())
    assert.match(idx, /验收报告/)
  } finally { try { child.kill() } catch {}; await new Promise((r) => setTimeout(r, 200)); fs.rmSync(tmp, { recursive: true, force: true }) }
})

await ta('bin/init.mjs --copy-core generates a fully standalone runnable project', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fac-init-'))
  const out = path.join(tmp, 'app')
  const r = spawnSync(process.execPath, [path.join(KIT, 'bin/init.mjs'), '--out', out, '--name', 'app', '--copy-core'], { encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 0, r.stderr)
  for (const f of ['project.yaml', 'README.md', 'package.json', '.gitignore', 'core/config.mjs', 'mcp/server.mjs', 'bin/local.mjs', 'adapters/demo/adapter.mjs', 'cases/L0/01-smoke.yaml'])
    assert.ok(fs.existsSync(path.join(out, f)), `missing ${f}`)
  assert.match(fs.readFileSync(path.join(out, 'adapters/demo/adapter.mjs'), 'utf8'), /export default/)
  const demo = spawnSync(process.execPath, [path.join(out, 'bin/local.mjs'), 'demo'], { cwd: out, encoding: 'utf8', timeout: 60000 })
  assert.equal(demo.status, 0, demo.stderr)
  assert.match(demo.stdout, /本地闭环完成|逐条验收/)
  fs.rmSync(tmp, { recursive: true, force: true })
})

console.log(`\n[cli] 共 ${pass} 项，失败 0 项`)
