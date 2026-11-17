// 取数：稀疏克隆第三方已解包仓库，只落构建用到的目录，并记录实际 HEAD sha 以便回溯。
// 首次 clone 带 --filter=blob:none，后续 fetch --depth 1 增量，始终跟 main。
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface SourceSpec {
  name: string
  repo: string
  paths: string[]
  branch: string
}

export interface SourceResult {
  name: string
  dir: string
  sha: string
  files: number
}

export const SOURCES: SourceSpec[] = [
  {
    name: 'ss-lua',
    repo: 'https://github.com/MakoStar/ss-lua',
    paths: ['Lua/Game/UI/Avg/_cn/Config', 'Lua/Game/UI/Avg/_cn/Preset'],
    branch: 'main',
  },
  {
    name: 'ss-data',
    repo: 'https://github.com/MakoStar/ss-data',
    paths: ['CN/bin', 'CN/language/zh_CN'],
    branch: 'main',
  },
]

// 取数目录下的两个仓库名，流水线与校验脚本共用同一约定
export const SOURCE_DIRS = {
  lua: join('ss-lua', 'Lua', 'Game', 'UI', 'Avg', '_cn'),
  data: join('ss-data', 'CN'),
}

interface GitOptions {
  cwd?: string
  what: string
}

function git(args: string[], { cwd, what }: GitOptions): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout || '').trim().slice(0, 1200)
    throw new Error(`${what} 失败（git ${args[0]}，退出码 ${r.status}）：${detail}`)
  }
  return (r.stdout ?? '').trim()
}

function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0
  let n = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(join(dir, entry.name))
    else n++
  }
  return n
}

// 已有仓库走增量同步，没有才做首次稀疏克隆
function syncOne(spec: SourceSpec, dest: string, offline: boolean): SourceResult {
  const fresh = existsSync(join(dest, '.git'))
  if (!offline) {
    if (fresh) {
      git(['fetch', '--depth', '1', 'origin', spec.branch], { cwd: dest, what: `${spec.name} fetch` })
      git(['reset', '--hard', 'FETCH_HEAD'], { cwd: dest, what: `${spec.name} reset` })
      git(['sparse-checkout', 'set', ...spec.paths], { cwd: dest, what: `${spec.name} sparse-checkout` })
    } else {
      git(
        ['clone', '--filter=blob:none', '--sparse', '--depth', '1', '--branch', spec.branch, spec.repo, dest],
        { what: `${spec.name} clone` },
      )
      git(['sparse-checkout', 'set', ...spec.paths], { cwd: dest, what: `${spec.name} sparse-checkout` })
    }
  } else if (!fresh) {
    throw new Error(`${spec.name} 离线模式但 ${dest} 不存在`)
  }
  const sha = git(['rev-parse', 'HEAD'], { cwd: dest, what: `${spec.name} rev-parse` })
  const files = countFiles(join(dest, spec.paths[0]))
  return { name: spec.name, dir: dest, sha, files }
}

export function fetchSources(destRoot: string, options: { offline?: boolean } = {}): SourceResult[] {
  const root = resolve(destRoot)
  const offline = options.offline === true
  return SOURCES.map((spec) => {
    const dest = join(root, spec.name)
    const result = syncOne(spec, dest, offline)
    console.log(`${spec.name}: ${result.sha.slice(0, 8)} · ${result.files} 个文件`)
    return result
  })
}

function parseArgs(argv: string[]): Record<string, string | undefined> {
  const args: Record<string, string | undefined> = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i]?.startsWith('--')) continue
    const key = argv[i].slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      args[key] = 'true'
      continue
    }
    args[key] = next
    i++
  }
  return args
}

function main(): void {
  const args = parseArgs(process.argv.slice(2))
  const dest = args.dest ?? 'work/sources'
  try {
    fetchSources(dest, { offline: args.offline !== undefined })
  } catch (err) {
    console.error(`✗ 取数失败：${String(err)}`)
    process.exit(1)
  }
  console.log(`✓ 取数完成：${resolve(dest)}`)
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main()
