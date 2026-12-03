// deploy:cf 的跨平台包装：先保证 CRON_SECRET 存在（缺失则生成占位密钥），再把它作为 Worker 变量注入部署。
//
// 不用 shell 的 $(...) 取密钥：npm run 在 Windows 上走 cmd.exe，命令替换不通用。
// 密钥只经 --var 传给 wrangler，不写进 wrangler.jsonc 或任何入库文件。
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

function run(cmd: string, args: string[], capture = false): string {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    shell: process.platform === 'win32',
    encoding: 'utf8',
  })
  if (r.status !== 0) process.exit(r.status ?? 1)
  return (r.stdout ?? '').trim()
}

const secret = run('npx', ['tsx', 'scripts/ensure-cron-secret.ts'], true)
if (secret === '') {
  console.error('CRON_SECRET 生成失败，部署中止')
  process.exit(1)
}

run('npx', ['wrangler', 'deploy', '--var', `CRON_SECRET:${secret}`])
