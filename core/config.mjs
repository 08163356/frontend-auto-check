/**
 * Single source of truth for every environment-specific value.
 *
 * Rule: core never hardcodes a host, port, path, identity header, branch or repository.
 * All of them live here and are read from (in priority order):
 *   1. explicit overrides passed by the caller
 *   2. environment variables
 *   3. project.yaml / project.local.yaml (parseYaml subset; no third-party parser)
 *   4. safe defaults (localhost only, no credentials)
 *
 * No secret is ever written to disk by this kit. Tokens come from env or a file the
 * operator keeps outside the repository (config.tokenFile).
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parseYaml } from './yaml.mjs'

export const DEFAULTS = {
  project: { name: 'my-project', suiteName: '冒烟测试', adapter: './adapters/demo/adapter.mjs' },
  runtime: { root: './runtime', results: 'results', workspaces: 'workspaces', contrib: 'contrib', baseline: 'baseline' },
  cases: { root: 'cases', layers: ['L0', 'L1', 'L2'] },
  schema: { primitives: 'schema/primitives.json', assertions: 'schema/assertions.json', case: 'schema/case.schema.json' },
  report: { base: 'http://localhost:9090', port: 9090, host: '127.0.0.1' },
  agent: { url: 'http://localhost:9091', port: 9091, host: '127.0.0.1', token: '', tokenFile: '' },
  mcp: { port: 9092, host: '127.0.0.1', token: '', tokenFile: '' },
  identity: { header: '', valueFrom: 'user', staticValue: '' },
  target: { baseUrl: 'http://localhost:8080', entryMode: 'native', branch: 'main', allowMutation: false },
  git: { remote: '', branch: 'main', cloneDir: '', authorName: 'auto-check-bot', authorEmail: 'bot@localhost' },
  busy: { sandboxMin: 3, readonlyMin: 10, fullMin: 40, onlyMin: 5, probeMin: 2 },
  limits: { maxFileBytes: 262144, maxFilesPerWorkspace: 200, workspaceTtlHours: 72, maxFixRounds: 3 },
}

const ENV_MAP = {
  'FAC_PROJECT_NAME': ['project', 'name'],
  'FAC_SUITE_NAME': ['project', 'suiteName'],
  'FAC_ADAPTER': ['project', 'adapter'],
  'FAC_HOME': ['runtime', 'root'],
  'FAC_REPORT_BASE': ['report', 'base'],
  'FAC_REPORT_PORT': ['report', 'port'],
  'FAC_REPORT_HOST': ['report', 'host'],
  'FAC_AGENT_URL': ['agent', 'url'],
  'FAC_AGENT_PORT': ['agent', 'port'],
  'FAC_AGENT_HOST': ['agent', 'host'],
  'FAC_AGENT_TOKEN': ['agent', 'token'],
  'FAC_AGENT_TOKEN_FILE': ['agent', 'tokenFile'],
  'FAC_MCP_PORT': ['mcp', 'port'],
  'FAC_MCP_HOST': ['mcp', 'host'],
  'FAC_MCP_TOKEN': ['mcp', 'token'],
  'FAC_MCP_TOKEN_FILE': ['mcp', 'tokenFile'],
  'FAC_IDENTITY_HEADER': ['identity', 'header'],
  'FAC_IDENTITY_STATIC': ['identity', 'staticValue'],
  'FAC_TARGET_BASE_URL': ['target', 'baseUrl'],
  'FAC_TARGET_BRANCH': ['target', 'branch'],
  'FAC_GIT_REMOTE': ['git', 'remote'],
  'FAC_GIT_BRANCH': ['git', 'branch'],
  'FAC_GIT_CLONE_DIR': ['git', 'cloneDir'],
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object') return base
  const out = Array.isArray(base) ? [...base] : { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = deepMerge(base[k], v)
    else if (v !== undefined && v !== null) out[k] = v
  }
  return out
}

function clone(o) { return JSON.parse(JSON.stringify(o)) }

function readToken(entry) {
  const direct = String(entry?.token || '').trim()
  if (direct) return direct
  const f = String(entry?.tokenFile || '').trim()
  if (f) {
    try { return fs.readFileSync(path.resolve(f), 'utf8').trim() } catch { return '' }
  }
  return ''
}

/**
 * @param {object} opts { root, configFile, overrides, env }
 *   root       repository root (absolute). Defaults to cwd.
 *   configFile optional path to project.yaml. If omitted, looks for
 *              project.local.yaml then config/project.example.yaml then none.
 */
export function loadConfig(opts = {}) {
  const env = opts.env || process.env
  const root = path.resolve(opts.root || env.FAC_ROOT || process.cwd())
  let cfg = clone(DEFAULTS)

  const candidates = opts.configFile
    ? [path.resolve(opts.configFile)]
    : [
        path.join(root, 'project.local.yaml'),
        path.join(root, 'project.yaml'),
        path.join(root, 'config', 'project.yaml'),
      ]
  let usedFile = ''
  for (const f of candidates) {
    if (fs.existsSync(f)) {
      const parsed = parseYaml(fs.readFileSync(f, 'utf8'))
      cfg = deepMerge(cfg, parsed)
      usedFile = f
      break
    }
  }

  for (const [key, [section, field]] of Object.entries(ENV_MAP)) {
    if (env[key] === undefined || env[key] === '') continue
    const raw = env[key]
    const num = ['port'].includes(field) ? Number(raw) : raw
    cfg[section][field] = Number.isNaN(num) ? raw : num
  }
  if (opts.overrides) cfg = deepMerge(cfg, opts.overrides)

  const runtimeRoot = path.resolve(root, cfg.runtime.root)
  const resolveUnder = (p) => path.resolve(runtimeRoot, p)
  const resolved = {
    ...cfg,
    __root: root,
    __configFile: usedFile,
    __runtimeRoot: runtimeRoot,
    __resultsDir: resolveUnder(cfg.runtime.results),
    __workspacesDir: resolveUnder(cfg.runtime.workspaces),
    __contribDir: resolveUnder(cfg.runtime.contrib),
    __baselineDir: resolveUnder(cfg.runtime.baseline),
    __casesDir: path.resolve(root, cfg.cases.root),
    __schemaDir: path.resolve(root, path.dirname(cfg.schema.primitives)),
    __adapterPath: path.resolve(root, cfg.project.adapter),
    __agentToken: readToken(cfg.agent),
    __mcpToken: readToken(cfg.mcp),
  }
  return resolved
}

/** Ensure all runtime directories exist. Safe to call repeatedly. */
export function ensureDirs(cfg) {
  for (const d of [cfg.__runtimeRoot, cfg.__resultsDir, cfg.__workspacesDir, cfg.__contribDir, cfg.__baselineDir]) {
    fs.mkdirSync(d, { recursive: true })
  }
}

/** Produce a copy safe for logging / returning to an AI: no token, no absolute local paths. */
export function publicConfig(cfg) {
  return {
    project: cfg.project,
    report: cfg.report,
    agent: { url: cfg.agent.url, port: cfg.agent.port, tokenConfigured: !!cfg.__agentToken },
    mcp: { port: cfg.mcp.port, tokenConfigured: !!cfg.__mcpToken },
    identity: { header: cfg.identity.header || '(none)', mode: cfg.identity.valueFrom },
    target: { baseUrl: cfg.target.baseUrl, entryMode: cfg.target.entryMode, branch: cfg.target.branch, allowMutation: cfg.target.allowMutation },
    git: { remoteConfigured: !!cfg.git.remote, branch: cfg.git.branch },
    runtime: cfg.runtime,
    configFile: cfg.__configFile ? path.basename(cfg.__configFile) : '(defaults)',
  }
}

export const homeDir = () => path.join(os.homedir(), '.frontend-auto-check')
