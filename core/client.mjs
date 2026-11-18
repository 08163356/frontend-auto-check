/**
 * Thin HTTP client for remote deployment. In local mode the MCP does not use this
 * at all — it calls agent.handle() in-process, so no server is required.
 */
import http from 'node:http'
import https from 'node:https'

export function callRemote(cfg, method, pathname, body, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathname, cfg.agent.url)
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const lib = u.protocol === 'https:' ? https : http
    const req = lib.request(u, {
      method,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        ...(cfg.__agentToken ? { authorization: `Bearer ${cfg.__agentToken}` } : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        if (res.statusCode >= 400) {
          const e = new Error(json?.error || text.slice(0, 300))
          e.status = res.statusCode
          e.body = json
          return reject(e)
        }
        resolve(json)
      })
    })
    req.on('timeout', () => req.destroy(new Error(`timeout calling ${pathname}`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

export const get = (cfg, pathname) => callRemote(cfg, 'GET', pathname)
export const post = (cfg, pathname, body) => callRemote(cfg, 'POST', pathname, body)

/** Wait for a run to finish (remote or local dispatcher). */
export async function waitRun(dispatch, runId, { intervalMs = 2000, maxMs = 1800000, onTick = () => {} } = {}) {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const p = await dispatch('GET', '/progress', undefined, { runId })
    onTick(p)
    if (p.finished || p.crashed) return p
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`run ${runId} did not finish within ${maxMs}ms`)
}
