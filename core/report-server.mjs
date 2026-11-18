/**
 * Static report server. Serves <resultsDir>/<runId>/report.html and its json.
 * Chinese run ids are URL-encoded by clients; decode + validate before touching disk.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { isRunId } from './labels.mjs'

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
}

function safePath(urlPath, root) {
  let decoded
  try { decoded = decodeURIComponent(String(urlPath || '/').split('?')[0]) } catch { return '' }
  const rel = decoded.replace(/^\/+/, '')
  const full = path.resolve(root, rel)
  if (full !== root && !full.startsWith(root + path.sep)) return ''
  return full
}

function indexHtml(root) {
  const runs = fs.existsSync(root)
    ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
        .filter((n) => fs.existsSync(path.join(root, n, 'report.html'))).sort().reverse()
    : []
  return `<!doctype html><meta charset="utf-8"><title>验收报告</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 20px}a{color:#14332c}</style>
<h1>验收报告</h1><p>共 ${runs.length} 轮</p><ul>${runs.map((n) => `<li><a href="/${encodeURIComponent(n)}/report.html">${n}</a></li>`).join('') || '<li>还没有报告</li>'}</ul>`
}

/** Create (but do not start) the server; caller decides port. */
export function createReportServer(cfg) {
  const root = cfg.__resultsDir
  return http.createServer((req, res) => {
    try {
      const p = (req.url || '/').split('?')[0]
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return res.end(indexHtml(root))
      }
      if (req.method === 'GET' && p === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ok: true, service: 'report', root: 'results' }))
      }
      const full = safePath(p, root)
      if (!full) { res.writeHead(400); return res.end('bad path') }
      // first segment must be a valid run id
      const rel = path.relative(root, full).replaceAll('\\', '/')
      const first = rel.split('/')[0]
      if (first && !isRunId(first)) { res.writeHead(400); return res.end('bad run id') }
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); return res.end('not found') }
      res.writeHead(200, { 'content-type': TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream' })
      fs.createReadStream(full).pipe(res)
    } catch (e) {
      res.writeHead(500); res.end(String(e.message))
    }
  })
}

export function startReportServer(cfg) {
  return new Promise((resolve, reject) => {
    const server = createReportServer(cfg)
    server.once('error', reject)
    server.listen(cfg.report.port, cfg.report.host, () => resolve(server))
  })
}
