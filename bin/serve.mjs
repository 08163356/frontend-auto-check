#!/usr/bin/env node
/**
 * Independent deployment: agent HTTP + report HTTP + MCP HTTP, all on localhost
 * (bind to a real host via project.local.yaml). No changes to the caller's project.
 *
 *   node bin/serve.mjs
 *   FAC_MODE=remote node mcp/server.mjs --http   # optional separate MCP process
 */
import { loadConfig, publicConfig } from '../core/config.mjs'
import { loadAdapter } from '../mcp/server.mjs'
import { createHttpAgent } from '../core/http-agent.mjs'
import { startReportServer } from '../core/report-server.mjs'

const cfg = loadConfig({ root: process.env.FAC_ROOT || process.cwd() })
const adapter = await loadAdapter(cfg)

const report = await startReportServer(cfg)
console.error(`[serve] report  http://${cfg.report.host}:${cfg.report.port}`)

const { listen } = createHttpAgent(cfg, adapter)
const agentServer = await listen()
console.error(`[serve] agent   http://${cfg.agent.host}:${cfg.agent.port}`)
console.error('[serve] config  ' + JSON.stringify(publicConfig(cfg)))
console.error('[serve] press Ctrl+C to stop')

const stop = () => { report.close(); agentServer.close(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
