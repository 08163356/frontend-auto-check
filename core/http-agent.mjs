/**
 * Wrap createAgent().handle() in an HTTP server for independent deployment.
 * Optional bearer token; no token configured means open access (intended for
 * an isolated internal runner host only — the kit itself never exposes secrets).
 */
import http from 'node:http'
import { createAgent } from './agent.mjs'
import { ensureDirs } from './config.mjs'

export function createHttpAgent(cfg, adapter) {
  ensureDirs(cfg)
  const agent = createAgent({ cfg, adapter })
  const server = http.createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization' }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
    if (cfg.__agentToken && req.headers.authorization !== `Bearer ${cfg.__agentToken}`) {
      res.writeHead(401, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'unauthorized' }))
    }
    let pathname = '/', q = new URLSearchParams()
    try {
      const u = new URL(req.url || '/', 'http://localhost')
      pathname = u.pathname
      q = u.searchParams
    } catch {}
    if (req.method === 'GET' && pathname === '/ping') {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ pong: true, version: '0.1.0' }))
    }
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      let body = {}
      if (chunks.length) { try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {} }
      try {
        const out = await agent.handle(req.method, pathname, body, q)
        res.writeHead(200, { ...cors, 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(out))
      } catch (e) {
        const code = e.code === 404 || e.code === 409 || e.code === 503 ? e.code : 400
        res.writeHead(code, { ...cors, 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: String(e.message || e), code, ...(e.busy ? { busy: e.busy } : {}) }))
      }
    })
  })
  return { server, agent,
    listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(cfg.agent.port, cfg.agent.host, () => resolve(server)) }) }
}
