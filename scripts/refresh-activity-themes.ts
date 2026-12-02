/**
 * 单独刷新数据包里的「活动期次对照表」（`catalog/activity-themes.json`）。
 *
 * 背景：完整重建数据包要跑整条解包→反编译→打包流水线，活动对照表只是其中一小块，
 * 游戏更新后想先把新的期次↔主题↔素材对照补进已有数据包时，用这个脚本更轻。
 *
 * 用法：
 *   npx tsx --tsconfig tsconfig.app.json scripts/refresh-activity-themes.ts \
 *     --data <解包数据目录（含 bin/ 与哈希 bin）> --out <数据包目录>
 *
 * 找不到活动表时不动数据包（不写文件、不改 manifest）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { buildActivityThemes } from '../src/parse/activity-themes'

function parseArgs(argv: string[]): Record<string, string | undefined> {
  const args: Record<string, string | undefined> = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue
    const key = argv[i].slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) continue
    args[key] = next
    i++
  }
  return args
}

const args = parseArgs(process.argv)
const dataDir = args.data
const outDir = args.out
if (dataDir === undefined || outDir === undefined) {
  console.error('用法：refresh-activity-themes.ts --data <解包数据目录> --out <数据包目录>')
  process.exit(2)
}

const themes = buildActivityThemes(dataDir)
if (themes === null) {
  console.error('解包数据里没找到 ActivityStory / ActivityStoryChapter 两张表，数据包未改动')
  process.exit(1)
}

mkdirSync(join(outDir, 'catalog'), { recursive: true })
// 紧凑序列化与 build-data-package 的 writeJson 保持同一口径，避免刷新后字节风格回退
writeFileSync(
  join(outDir, 'catalog', 'activity-themes.json'),
  JSON.stringify({ themes }) + '\n',
  'utf8',
)

const manifestPath = join(outDir, 'manifest.json')
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    paths?: Record<string, unknown>
  }
  manifest.paths = { ...(manifest.paths ?? {}), activityThemes: 'catalog/activity-themes.json' }
  writeFileSync(manifestPath, JSON.stringify(manifest) + '\n', 'utf8')
}

console.log(`活动期次 ${themes.length} 期，逐篇图 ${themes.reduce((n, t) => n + Object.keys(t.stories).length, 0)} 张`)
