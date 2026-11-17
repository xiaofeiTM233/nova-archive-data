// 本地数据包静态服务器（node 内置模块，零依赖），默认服务仓库同级的 ../story-data，端口 4174，带 CORS 供 dev 页面跨域。
// 用法：npm run serve:data -- [--root <数据包目录>] [--port <端口>]
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const opt = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? (argv[i + 1] as string) : fallback
}

const DEFAULT_ROOT = fileURLToPath(new URL('../../story-data', import.meta.url))
const ROOT = resolve(opt('root', DEFAULT_ROOT))
const PORT = Number(opt('port', process.env.PORT ?? '4174'))

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

createServer((req, res) => {
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'))
  const file = join(ROOT, path === '/' || path === '\\' ? 'manifest.json' : path)
  // 前缀比对必须带分隔符，否则同级目录前缀相同的路径会绕过根目录限制
  if (!file.startsWith(ROOT + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'not found', path }))
    return
  }
  res.writeHead(200, {
    'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'access-control-allow-origin': '*',
    'cache-control': 'no-cache',
  })
  createReadStream(file).pipe(res)
}).listen(PORT, () => {
  console.log(`story-data 服务: http://localhost:${String(PORT)}  (根目录 ${ROOT})`)
})
