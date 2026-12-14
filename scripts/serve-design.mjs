// scripts/serve-design.mjs — 只读静态服务器，用于在浏览器里看 docs/design 下的验收页。
// 开发期工具，不进 npm 包。绑定 127.0.0.1，只服务 docs/design 目录。
//
//   node scripts/serve-design.mjs [--port 8931]
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join, resolve, extname, normalize } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = join(ROOT, 'docs', 'design')
const argPort = (() => { const i = process.argv.indexOf('--port'); return i > 0 ? Number(process.argv[i + 1]) : 8931 })()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'
}

const server = createServer((req, res) => {
  try {
    let rel = decodeURIComponent((req.url || '/').split('?')[0])
    if (rel === '/' || rel === '') rel = '/preview-panel.gen.html'
    // 只允许 docs/design 之下的文件（normalize 后必须仍在 DIR 内）。
    const abs = normalize(join(DIR, rel))
    if (!abs.startsWith(DIR)) { res.writeHead(403); res.end('forbidden'); return }
    if (!existsSync(abs) || !statSync(abs).isFile()) { res.writeHead(404); res.end('not found'); return }
    const body = readFileSync(abs)
    res.writeHead(200, { 'Content-Type': MIME[extname(abs).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.end(body)
  } catch (e) {
    res.writeHead(500); res.end(String(e && e.message || e))
  }
})

server.listen(argPort, '127.0.0.1', () => {
  console.log('design preview: http://127.0.0.1:' + argPort + '/')
  console.log('serving ' + DIR)
})
