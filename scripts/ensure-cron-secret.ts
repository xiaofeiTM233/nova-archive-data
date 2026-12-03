// 部署期兜底：CRON_SECRET 缺失时生成随机占位密钥，保证公网重建路由永不以空密钥裸奔。
//
// 密钥落在 .dev.vars（已 gitignore）：本地 wrangler dev 直接可用，deploy:cf 从同一文件取值注入 Worker 变量。
// 已有密钥时原样复用，不覆盖——用户在控制台或 .dev.vars 里配的真密钥优先。
//
// 用法：tsx scripts/ensure-cron-secret.ts
//   stdout 只打印密钥本身（供 shell 捕获），提示信息走 stderr。
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VARS = join(ROOT, '.dev.vars')
const KEY = 'CRON_SECRET'

function readVar(name: string): string | undefined {
  if (!existsSync(VARS)) return undefined
  for (const line of readFileSync(VARS, 'utf8').split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq < 0) continue
    if (line.slice(0, eq).trim() !== name) continue
    const value = line.slice(eq + 1).trim()
    return value === '' ? undefined : value
  }
  return undefined
}

function writeVar(name: string, value: string): void {
  const lines = existsSync(VARS)
    ? readFileSync(VARS, 'utf8').split(/\r?\n/).filter((l) => l !== '' && l.slice(0, l.indexOf('=')).trim() !== name)
    : []
  lines.push(`${name}=${value}`)
  writeFileSync(VARS, lines.join('\n') + '\n', 'utf8')
}

const existing = readVar(KEY)
if (existing !== undefined) {
  process.stdout.write(existing)
  process.exit(0)
}

// 32 字节 base64url：够长到不可猜，也短到能贴进命令行与 URL
// stdout 只出密钥（调用方靠它捕获），人读的提示全部走 stderr
const generated = randomBytes(32).toString('base64url')
writeVar(KEY, generated)
process.stderr.write(`⚠ ${KEY} 未配置，已生成随机占位密钥并写入 .dev.vars（部署时会作为 Worker 变量注入）\n`)
process.stderr.write(`  手动触发请用：Authorization: Bearer ${generated}\n`)
process.stdout.write(generated)

