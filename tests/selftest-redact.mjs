/**
 * Hard gate for a PUBLIC repository: no internal addresses, hostnames, accounts,
 * tokens, private keys, product-specific names, or local absolute paths.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['.git', 'node_modules', 'runtime', 'results', 'workspaces', 'baseline', 'assets'])
const TEXT_EXT = /\.(mjs|js|json|yaml|yml|md|txt|ps1|bat|sh|gitignore|env)$/i

const PATTERNS = [
  ['内网 IP', /\b(?:9|10|11|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g],
  ['内部域名', /\b[\w-]+\.(?:woa|oa|tencent|woa\.com)\.[\w.]+/gi],
  ['公司 git', /git@[\w.-]+\.[\w.-]+:[\w/-]+\.git/gi],
  ['内部 git 域', /git\.(?:woa|oa|tencent)[\w.-]*/gi],
  ['认证 token', /\b(?:sgt_|ghp_|gho_|github_pat_)[A-Za-z0-9_]{8,}/g],
  ['SSH 公钥', /ssh-ed25519\s+AAAAC3NzaC1lZDI1NTE5AAAA/g],
  ['Bearer 值', /Bearer\s+[A-Za-z0-9_\-.]{16,}/g],
  ['业务产品名', /SGameTools|sgame_platform|OnlyOffice|onlyoffice|ospy|Staffname|WebTool|smoke-228|太湖|axinglu/gi],
  ['本机绝对路径', /[A-Z]:\\(?:axing|Users|Users\\axinglu)|G:\\axingSpace|D:\\axingSpace|~\/\.sgame/gi],
  ['token 文件名', /\.sgame-smoke|\.git-credentials|agent-token\.txt/gi],
]

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (e.name === '.gitignore' || TEXT_EXT.test(e.name)) out.push(full)
  }
  return out
}

const files = walk(KIT)
const hits = []
for (const f of files) {
  // The redaction policy document itself legitimately describes forbidden patterns.
  // Internal-only reports contain intranet addresses and screenshots; they are
  // gitignored and never enter the public repository, so the gate skips them.
  const rel = path.relative(KIT, f).replaceAll('\\', '/')
  if (rel === 'docs/06-脱敏清单.md' || rel.startsWith('tests/selftest-redact') || rel.startsWith('articles/internal-')) continue
  const text = fs.readFileSync(f, 'utf8')
  for (const [label, re] of PATTERNS) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) hits.push({ rel, label, sample: m[0].slice(0, 60) })
  }
}

console.log(`[redact] 扫描 ${files.length} 个文本文件`)
if (hits.length) {
  for (const h of hits.slice(0, 40)) console.log(`  FAIL ${h.rel}: ${h.label} → ${h.sample}`)
  console.log(`\n[redact] 命中 ${hits.length} 处，公共仓库不允许推送`)
  process.exit(1)
}
console.log('[redact] 0 处敏感信息，允许推送')
