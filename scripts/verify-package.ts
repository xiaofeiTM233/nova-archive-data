// 数据包回归对比：以既有产物为基线，逐文件语义比对（忽略 manifest 时间戳与 JSON 缩进）。
// 用法：npm run verify:package -- --base <基线包> --target <新包> [--out <报告>]
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const argv = process.argv.slice(2)
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`)
  const v = argv[i + 1]
  return i >= 0 && v !== undefined && !v.startsWith('--') ? v : undefined
}

// manifest 的时间戳每次都变，比对时跳过
const IGNORED_MANIFEST_KEYS = new Set(['generatedAt', 'version'])

interface Diff {
  file: string
  path: string
  base: unknown
  target: unknown
}

function walk(dir: string, base = dir, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, base, out)
    else out.push(relative(base, p))
  }
  return out
}

function listDiff(a: unknown, b: unknown, path: string, out: Diff[], file: string, skip: Set<string>, limit: number): void {
  if (out.length >= limit) return
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push({ file, path, base: a, target: b })
      return
    }
    if (a.length !== b.length) out.push({ file, path: `${path}.length`, base: a.length, target: b.length })
    for (let i = 0; i < Math.min(a.length, b.length); i++) listDiff(a[i], b[i], `${path}[${i}]`, out, file, skip, limit)
    return
  }
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (path === '' && skip.has(k)) continue
      listDiff(a[k], b[k], path === '' ? k : `${path}.${k}`, out, file, skip, limit)
    }
    return
  }
  if (a !== b) out.push({ file, path, base: a, target: b })
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function main(): void {
  const base = opt('base')
  const target = opt('target')
  if (base === undefined || target === undefined) {
    console.error('用法：verify-package.ts --base <基线包> --target <新包> [--out <报告>]')
    process.exit(2)
  }
  const baseDir = resolve(base)
  const targetDir = resolve(target)
  const outPath = resolve(opt('out') ?? join('work', 'regression-report.json'))

  const baseFiles = new Set(walk(baseDir))
  const targetFiles = new Set(walk(targetDir))
  const missing = [...baseFiles].filter((f) => !targetFiles.has(f))
  const extra = [...targetFiles].filter((f) => !baseFiles.has(f))
  const diffs: Diff[] = []
  let compared = 0

  for (const f of baseFiles) {
    if (!targetFiles.has(f)) continue
    compared++
    const a = readFileSync(join(baseDir, f), 'utf8')
    const b = readFileSync(join(targetDir, f), 'utf8')
    if (a === b) continue
    if (!f.toLowerCase().endsWith('.json')) {
      diffs.push({ file: f, path: '<bytes>', base: a.length, target: b.length })
      continue
    }
    const skip = f === 'manifest.json' ? IGNORED_MANIFEST_KEYS : new Set<string>()
    listDiff(readJson(join(baseDir, f)), readJson(join(targetDir, f)), '', diffs, f, skip, 200)
  }

  const report = { base: baseDir, target: targetDir, compared, missing, extra, diffCount: diffs.length, diffs }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log(`比对 ${compared} 个文件：缺失 ${missing.length}、新增 ${extra.length}、内容差异 ${diffs.length}`)
  if (extra.length > 0) console.log(`  新增（上游更全，非失败）：${extra.slice(0, 5).join('、')}${extra.length > 5 ? ' …' : ''}`)

  if (missing.length > 0 || diffs.length > 0) {
    for (const m of missing.slice(0, 10)) console.error(`  ✗ 缺失 ${m}`)
    for (const d of diffs.slice(0, 20)) {
      console.error(`  ✗ ${d.file} ${d.path}: ${JSON.stringify(d.base)} ≠ ${JSON.stringify(d.target)}`)
    }
    console.error(`\n✗ 回归对比未通过，完整报告：${outPath}`)
    process.exit(1)
  }
  console.log(`✓ 回归对比通过（报告：${outPath}）`)
}

main()
