// 表等价性门禁：逐行比对 ss-data 的 JSON 与本地解包的 .bytes，任何字段不等即非零退出。
// 这是切换第三方数据源的唯一依据，用法见文件末尾的 CLI 约定。
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import {
  loadChatTable,
  loadStoryChapterTable,
  loadStoryTable,
  type LoadedTable,
  type NamedRow,
} from '../src/data/tables'

function parseArgs(argv: string[]): Record<string, string | undefined> {
  const args: Record<string, string | undefined> = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i]?.startsWith('--')) continue
    const key = argv[i].slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) continue
    args[key] = next
    i++
  }
  return args
}

interface Diff {
  table: string
  key: number
  field: string
  bytes: unknown
  json: unknown
}

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => same(x, b[i]))
  }
  if (typeof a === 'number' && typeof b === 'number') return a === b
  return a === b
}

function compareTable(
  name: string,
  bytes: LoadedTable<NamedRow>,
  json: LoadedTable<NamedRow>,
  diffs: Diff[],
): { rows: number; compared: number } {
  const byKey = new Map(json.rows.map((r) => [r.Id as number, r]))
  let compared = 0
  for (const bRow of bytes.rows) {
    const key = bRow.Id as number
    const jRow = byKey.get(key)
    if (jRow === undefined) {
      diffs.push({ table: name, key, field: '<row>', bytes: 'present', json: 'missing' })
      continue
    }
    compared++
    for (const field of Object.keys(bRow)) {
      if (field === 'row') continue
      const a = bRow[field]
      const b = jRow[field]
      if (!same(a, b)) diffs.push({ table: name, key, field, bytes: a, json: b })
    }
  }
  for (const jRow of json.rows) {
    if (!bytes.rows.some((r) => r.Id === jRow.Id)) {
      diffs.push({ table: name, key: jRow.Id as number, field: '<row>', bytes: 'missing', json: 'present' })
    }
  }
  return { rows: bytes.rows.length, compared }
}

function main(): void {
  const args = parseArgs(process.argv)
  if (args.bytes === undefined || args.json === undefined) {
    console.error('用法：verify-tables.ts --bytes <解包数据目录> --json <ss-data CN/bin> [--out <报告>]')
    process.exit(2)
  }
  const bytesDir = resolve(args.bytes)
  const jsonDir = resolve(args.json)
  const outPath = resolve(args.out ?? 'work/table-diff.json')

  const diffs: Diff[] = []
  const summary: { table: string; format: [string, string]; rows: number; compared: number }[] = []

  const pairs = [
    ['story', loadStoryTable(bytesDir), loadStoryTable(jsonDir)],
    ['chat', loadChatTable(bytesDir), loadChatTable(jsonDir)],
    ['storychapter', loadStoryChapterTable(bytesDir), loadStoryChapterTable(jsonDir)],
  ] as const

  for (const [name, bytes, json] of pairs) {
    if (bytes === null || json === null) {
      console.error(`✗ ${name}：来源缺失（bytes=${bytes === null ? '缺' : '有'} json=${json === null ? '缺' : '有'}）`)
      process.exit(1)
    }
    const stat = compareTable(name, bytes, json, diffs)
    summary.push({ table: name, format: [bytes.format, json.format], rows: stat.rows, compared: stat.compared })
    console.log(`${name}: ${stat.rows} 行（${bytes.format} vs ${json.format}），比对 ${stat.compared} 行`)
  }

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify({ summary, diffCount: diffs.length, diffs }, null, 2))

  if (diffs.length > 0) {
    console.error(`\n✗ 发现 ${diffs.length} 处差异（前 30 条）：`)
    for (const d of diffs.slice(0, 30)) {
      console.error(`  ${d.table}[${d.key}].${d.field}: bytes=${JSON.stringify(d.bytes)} json=${JSON.stringify(d.json)}`)
    }
    console.error(`\n完整报告：${outPath}`)
    process.exit(1)
  }
  console.log(`\n✓ 三表全等（报告：${outPath}）`)
}

main()
