// 数值表读取层：ss-data 的 JSON（按字段名）与本地 .bytes（按字段号映射）归一成同一套具名行，消费侧不再接触字段号。
// 字段映射由 scripts/verify-tables.ts 对 219/570/11 行逐行比对两侧数据反推得出。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { parseTableBytes } from '../parse/table-bytes'

// 值的种类：决定 .bytes 的字段号怎么解释、JSON 的值怎么归一
type Kind = 'num' | 'str' | 'bool' | 'nums' | 'strs'

interface FieldSpec {
  name: string
  kind: Kind
}
// 一行表数据：具名字段 + `row`（表内行序，供稳定排序）。
export type NamedRow = Record<string, unknown> & { row: number }

export interface StoryRow extends NamedRow {
  Id: number
  StoryId: string
  Chapter: number
  Index: string
  Title: string
  Desc: string
  TrialBuild?: number
  ConditionId?: string
  IsBranch: boolean
  IsBattle: boolean
  EnterMethod?: number
  Reward?: number
  RewardDisplay?: string
  // 父脚本 id（repeated；表序有意义，分支图按它连边）
  ParentStoryId: string[]
  HasEvidence?: boolean
  AvgLuaName?: string
  // 关卡 id（repeated）
  FloorId: number[]
  PreviewMonsterGroupId?: number
  Recommend?: string
  Aim?: string
  IsLast?: boolean
  AvgMotion?: string
  MemoryType?: number
}

export interface ChatRow extends NamedRow {
  Id: number
  AddressBookId: number
  AVGId: string
  AVGGroupId: string
  PreChatId?: number
  Priority?: number
  TriggerType?: number
  TriggerCond?: number
  TriggerCondParam?: string
  Reward1?: number
  RewardQty1?: number
}

export interface StoryChapterRow extends NamedRow {
  Id: number
  Type?: number
  WorldClass?: number
  PrevStories: string[]
  Index?: string
  Name?: string
  Desc?: string
  // `Icon/MapChapter/chapter_stage_XX`
  ChapterIcon?: string
  // `UI/big_sprites/banner_avg_chapterXX`
  BannerIcon?: string
  ChapterYear?: string
  UnlockShowStoryId?: string
  OpenTime?: string
  StoryPanelId?: number
  StoryLineId?: number
}

export type TableFormat = 'json' | 'bytes'

export interface LoadedTable<T extends NamedRow> {
  format: TableFormat
  file: string
  rows: T[]
}

// story：219 行实测映射

const STORY_FIELDS: Record<number, FieldSpec> = {
  1: { name: 'Id', kind: 'num' },
  2: { name: 'StoryId', kind: 'str' },
  3: { name: 'Chapter', kind: 'num' },
  4: { name: 'Index', kind: 'str' },
  5: { name: 'Title', kind: 'str' },
  6: { name: 'Desc', kind: 'str' },
  7: { name: 'TrialBuild', kind: 'num' },
  8: { name: 'ConditionId', kind: 'str' },
  9: { name: 'IsBranch', kind: 'bool' },
  10: { name: 'IsBattle', kind: 'bool' },
  11: { name: 'EnterMethod', kind: 'num' },
  12: { name: 'Reward', kind: 'num' },
  13: { name: 'RewardDisplay', kind: 'str' },
  14: { name: 'ParentStoryId', kind: 'strs' },
  15: { name: 'HasEvidence', kind: 'bool' },
  16: { name: 'AvgLuaName', kind: 'str' },
  17: { name: 'FloorId', kind: 'nums' },
  18: { name: 'PreviewMonsterGroupId', kind: 'num' },
  19: { name: 'Recommend', kind: 'str' },
  20: { name: 'Aim', kind: 'str' },
  21: { name: 'IsLast', kind: 'bool' },
  22: { name: 'AvgMotion', kind: 'str' },
  23: { name: 'MemoryType', kind: 'num' },
}

// chat：570 行实测映射（f8 不存在）

const CHAT_FIELDS: Record<number, FieldSpec> = {
  1: { name: 'Id', kind: 'num' },
  2: { name: 'AddressBookId', kind: 'num' },
  3: { name: 'AVGId', kind: 'str' },
  4: { name: 'AVGGroupId', kind: 'str' },
  5: { name: 'PreChatId', kind: 'num' },
  6: { name: 'Priority', kind: 'num' },
  7: { name: 'TriggerType', kind: 'num' },
  9: { name: 'TriggerCond', kind: 'num' },
  10: { name: 'TriggerCondParam', kind: 'str' },
  11: { name: 'Reward1', kind: 'num' },
  12: { name: 'RewardQty1', kind: 'num' },
}

// storychapter：11 行实测映射

const STORY_CHAPTER_FIELDS: Record<number, FieldSpec> = {
  1: { name: 'Id', kind: 'num' },
  2: { name: 'Type', kind: 'num' },
  3: { name: 'WorldClass', kind: 'num' },
  4: { name: 'PrevStories', kind: 'strs' },
  5: { name: 'Index', kind: 'str' },
  6: { name: 'Name', kind: 'str' },
  7: { name: 'Desc', kind: 'str' },
  8: { name: 'ChapterIcon', kind: 'str' },
  9: { name: 'BannerIcon', kind: 'str' },
  10: { name: 'ChapterYear', kind: 'str' },
  11: { name: 'UnlockShowStoryId', kind: 'str' },
  12: { name: 'OpenTime', kind: 'str' },
  13: { name: 'StoryPanelId', kind: 'num' },
  14: { name: 'StoryLineId', kind: 'str' },
}

// 文件定位

const EXTENSIONS = ['.json', '.bytes', '.bin'] as const

// 按表名找文件，大小写不敏感，兼容新版解包的 Story.bytes 与 ss-data 的 Story.json。
export function findTableFile(dir: string | undefined, base: string): string | null {
  if (dir === undefined) return null
  for (const sub of [dir, join(dir, 'bin')]) {
    let names: string[]
    try {
      names = readdirSync(sub)
    } catch {
      continue
    }
    const byLower = new Map(names.map((n) => [n.toLowerCase(), n]))
    for (const ext of EXTENSIONS) {
      const hit = byLower.get((base + ext).toLowerCase())
      if (hit === undefined) continue
      const full = join(sub, hit)
      try {
        if (statSync(full).isFile()) return full
      } catch {
        // 忽略坏链接
      }
    }
  }
  return null
}

// 归一

function toStr(v: unknown): string {
  if (typeof v === 'string') return v
  if (v instanceof Uint8Array) return Buffer.from(v).toString('utf8')
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

function toNum(v: unknown): number | undefined {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v))) return Number(v)
  return undefined
}

function toBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') return v === 'true' || v === '1'
  return undefined
}

// JSON 的 repeated 可能是数组也可能是单值，空数组视为无
function toList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  if (v === undefined || v === null) return []
  return [v]
}

// .bytes 的一个字段值转 JS 值，w=2 是字节串
function bytesValue(kind: Kind, w: number, v: number | Uint8Array): unknown {
  if (kind === 'str') return toStr(v)
  if (kind === 'num' || kind === 'nums') return w === 2 ? Number(toStr(v)) : (v as number)
  if (kind === 'bool') return w === 2 ? toBool(toStr(v)) : (v as number) !== 0
  return toStr(v)
}

const DEFAULTS: Record<string, unknown> = {
  IsBranch: false,
  IsBattle: false,
  ParentStoryId: [],
  FloorId: [],
  PrevStories: [],
}

function applyDefaults<T extends NamedRow>(row: NamedRow, fields: Record<number, FieldSpec>): T {
  for (const spec of Object.values(fields)) {
    if (row[spec.name] !== undefined) continue
    if (spec.kind === 'strs') row[spec.name] = DEFAULTS[spec.name] ?? []
    else if (spec.kind === 'nums') row[spec.name] = DEFAULTS[spec.name] ?? []
    else if (spec.kind === 'bool') row[spec.name] = DEFAULTS[spec.name] ?? false
    else if (spec.name in DEFAULTS) row[spec.name] = DEFAULTS[spec.name]
  }
  return row as T
}

// 表的主键字段名，所有表都是 Id
const KEY_FIELD = 'Id'

// 读一张表并归一成具名行：找不到文件返回 null，行按主键升序以保持图表布局稳定
export function loadTable<T extends NamedRow>(
  dir: string | undefined,
  base: string,
  fields: Record<number, FieldSpec>,
): LoadedTable<T> | null {
  const file = findTableFile(dir, base)
  if (file === null) return null
  const lower = file.toLowerCase()

  if (lower.endsWith('.json')) {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | unknown[]
    const entries: [string, Record<string, unknown>][] = Array.isArray(raw)
      ? raw.map((r, i) => [String(i), r as Record<string, unknown>])
      : (Object.entries(raw) as [string, Record<string, unknown>][])
    const rows: NamedRow[] = entries.map(([, r], i) => {
      const row: NamedRow = { row: i }
      for (const spec of Object.values(fields)) {
        const v = r[spec.name]
        if (v === undefined) continue
        if (spec.kind === 'str') row[spec.name] = toStr(v)
        else if (spec.kind === 'num') row[spec.name] = toNum(v)
        else if (spec.kind === 'bool') row[spec.name] = toBool(v)
        else if (spec.kind === 'strs') row[spec.name] = toList(v).map(toStr)
        else row[spec.name] = toList(v).map((x) => toNum(x) ?? 0)
      }
      return applyDefaults<T>(row, fields)
    })
    return { format: 'json', file, rows: sortByKey(rows) as T[] }
  }

  const { rows } = parseTableBytes(readFileSync(file), file)
  const out: NamedRow[] = rows.map(({ fields: fs }, i) => {
    const row: NamedRow = { row: i }
    for (const { f, w, v } of fs) {
      const spec = fields[f]
      if (spec === undefined) continue
      const val = bytesValue(spec.kind, w, v)
      if (spec.kind === 'strs') row[spec.name] = [...((row[spec.name] as string[] | undefined) ?? []), val]
      else if (spec.kind === 'nums') row[spec.name] = [...((row[spec.name] as number[] | undefined) ?? []), val]
      else if (row[spec.name] === undefined) row[spec.name] = val
    }
    return applyDefaults<T>(row, fields)
  })
  return { format: 'bytes', file, rows: sortByKey(out) as T[] }
}

function sortByKey(rows: NamedRow[]): NamedRow[] {
  return [...rows].sort((a, b) => {
    const ka = typeof a[KEY_FIELD] === 'number' ? (a[KEY_FIELD] as number) : Number.NaN
    const kb = typeof b[KEY_FIELD] === 'number' ? (b[KEY_FIELD] as number) : Number.NaN
    if (Number.isNaN(ka) || Number.isNaN(kb)) return a.row - b.row
    return ka - kb
  })
}

// 各表的便捷入口

export function loadStoryTable(dir: string | undefined): LoadedTable<StoryRow> | null {
  return loadTable<StoryRow>(dir, 'story', STORY_FIELDS)
}

export function loadChatTable(dir: string | undefined): LoadedTable<ChatRow> | null {
  return loadTable<ChatRow>(dir, 'chat', CHAT_FIELDS)
}

export function loadStoryChapterTable(dir: string | undefined): LoadedTable<StoryChapterRow> | null {
  return loadTable<StoryChapterRow>(dir, 'storychapter', STORY_CHAPTER_FIELDS)
}

// 活动两张表：消费方只认字符串内容不认字段号，JSON 直接摊平值，.bytes 仍走 activity-themes 的扫描路径
export function loadActivityStoryStrings(dir: string | undefined): string[][] | null {
  return loadStringRows(dir, 'activitystory')
}

export function loadActivityChapterStrings(dir: string | undefined): string[][] | null {
  return loadStringRows(dir, 'activitystorychapter')
}

function loadStringRows(dir: string | undefined, base: string): string[][] | null {
  const file = findTableFile(dir, base)
  if (file === null || !file.toLowerCase().endsWith('.json')) return null
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>
  const rows: string[][] = []
  for (const row of Object.values(raw)) {
    const strs: string[] = []
    for (const v of Object.values(row)) {
      if (typeof v === 'string') strs.push(v)
      else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') strs.push(x)
    }
    rows.push(strs)
  }
  return rows
}

// 文本表

// 读 --lang 目录下的文本表 JSON，文件名统一小写以对齐数据包契约 text/zh-CN/<小写>.json
export function loadLanguageTables(dir: string | undefined): Map<string, Record<string, string>> | null {
  if (dir === undefined || !existsSync(dir)) return null
  const out = new Map<string, Record<string, string>>()
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.json')) continue
    try {
      const raw = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>
      const table: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') table[k] = v
        else if (typeof v === 'number' || typeof v === 'boolean') table[k] = String(v)
      }
      out.set(name.replace(/\.json$/i, '').toLowerCase(), table)
    } catch {
      // 坏文件跳过，由调用方按缺失处理
    }
  }
  return out.size > 0 ? out : null
}
