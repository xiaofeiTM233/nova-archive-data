// 共享层同步校验 —— 两仓库的共用模块必须逻辑一致。
//
// 背景：nova-archive（查看器）与 nova-archive-data（数据生产）各自独立成仓，
// 但共用一组纯函数（markup 文本清洗 / text-rules 转义解码 / passes 拍与分支）。
// 两份实现一旦漂移，同一份数据包在两边会渲染出不同结果——这类 bug 极难定位，
// 所以这里做比对，任何不一致直接非零退出。
//
// 比对前先归一化 import 路径：两边的目录深度不同（查看器 core/parse/ vs 本仓库 shared/），
// 同一个模块在两侧的相对路径写法必然不一样，那是布局差异不是逻辑差异。
// 归一化后仍不一致，才是真正的实现漂移。
//
// 用法：npm run check:sync
//   默认可比对目录是 ../nova-archive（同级仓库）；可用 NOVA_VIEWER_DIR 覆盖。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// 共享模块 → 查看器里的对应位置。两边路径不同但内容必须一致。
const SHARED = [
  { file: 'src/shared/markup.ts', viewer: 'src/core/parse/markup.ts' },
  { file: 'src/shared/text-rules.ts', viewer: 'src/core/parse/text-rules.ts' },
  { file: 'src/shared/beats.ts', viewer: 'src/core/passes/beats.ts' },
  { file: 'src/shared/forks.ts', viewer: 'src/core/passes/forks.ts' },
  { file: 'src/shared/fold-animations.ts', viewer: 'src/core/passes/fold-animations.ts' },
  { file: 'src/shared/time-markers.ts', viewer: 'src/core/parse/time-markers.ts' },
  { file: 'src/data/types.ts', viewer: 'src/core/data/types.ts' },
] as const

const ROOT = resolve(import.meta.dirname, '..')
const VIEWER = resolve(process.env.NOVA_VIEWER_DIR ?? join(ROOT, '..', 'nova-archive'))

// 相对路径写法差异全部抹平：只保留模块文件名，目录前缀不参与比对。
// （查看器写 '../parse/markup'，本仓库写 './markup' —— 目录深度不同，模块是同一个）
const normalize = (text: string): string =>
  text.replace(/from '(\.\.?\/)+[^']*'/g, (m) => `from '${m.split('/').pop()}'`).replace(/\r\n/g, '\n')

const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

let failed = 0
for (const { file, viewer } of SHARED) {
  const a = join(ROOT, file)
  const b = join(VIEWER, viewer)
  let ha: string
  let hb: string
  try {
    ha = digest(normalize(readFileSync(a, 'utf8')))
    hb = digest(normalize(readFileSync(b, 'utf8')))
  } catch (err) {
    console.error(`✗ ${file}：读取失败（${err instanceof Error ? err.message : String(err)}）`)
    failed++
    continue
  }
  if (ha === hb) {
    console.log(`✓ ${file} ≡ ${viewer}`)
  } else {
    console.error(`✗ ${file} 与查看器的 ${viewer} 不一致（${ha.slice(0, 12)} ≠ ${hb.slice(0, 12)}）`)
    failed++
  }
}

if (failed > 0) {
  console.error(`\n${failed} 个共享文件与查看器不一致——同步后再提交。`)
  process.exit(1)
}
console.log(`\n共享层同步校验通过（${SHARED.length} 个文件）。`)
