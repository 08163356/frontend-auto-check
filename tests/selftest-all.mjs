#!/usr/bin/env node
/** Run every self-test. Exits non-zero on the first failure. */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const suites = ['selftest-core.mjs', 'selftest-local.mjs', 'selftest-remote.mjs', 'selftest-cli.mjs', 'selftest-redact.mjs']
let failed = false
for (const s of suites) {
  console.log(`\n==== ${s} ====`)
  const r = spawnSync(process.execPath, [path.join(HERE, s)], { stdio: 'inherit', encoding: 'utf8' })
  if (r.status !== 0) { failed = true; console.error(`FAILED: ${s}`); break }
}
if (failed) process.exit(1)
console.log('\n==== ALL GREEN ====')
