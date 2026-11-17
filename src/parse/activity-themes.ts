/**
 * 活动剧情对照表：从游戏的两张表里读出「期次 ↔ 活动主题 ↔ 素材」。
 *
 * 为什么需要它：活动期次的卡面横幅素材名是 `ep_event_<主题id>_banner`，
 * 主题 id 与期次号**没有推导关系**（第 1 期是 11100、第 2 期 20101、第 3 期又回到 10104），
 * 所以前端只能从游戏数据里读，不能在代码里写死对照表。
 *
 * 两张表（都在解包数据的哈希 bin 里，表名靠行内键前缀识别）：
 * - `ActivityStory`：一行一条活动剧情。行内带脚本 id（`STev_01_01`）、
 *   逐篇插图路径（`Icon/ActivityStory/ep_event01_01`），
 *   以及主题 id（`111000201` 的前 5 位 = 主题 id `11100`）。
 * - `ActivityStoryChapter`：一行一期活动的「剧情复盘」章节，
 *   带四个素材路径（`Icon/ActivityReview/ep_event_<主题id>_banner` / `_bg` / `_icon` / 标题字）。
 *
 * 两张表按**主题 id**连接：期次号从 `ActivityStory` 的脚本 id（`STev_XX_YY`）取，
 * 素材从 `ActivityStoryChapter` 取。素材路径压平成 ennead friendlyName（去掉目录前缀）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { loadActivityChapterStrings, loadActivityStoryStrings } from '../data/tables'
import { parseTableBytes, rowToRecord } from './table-bytes'

/** 一期活动的对照条目。 */
export interface ActivityTheme {
  /** 期次号（1–13，与篇目 id `STev_XX_YY` 的 `XX` 一致） */
  period: number
  /** 游戏内活动主题 id（`ActivityTheme.11100`） */
  themeId: string
  /** 卡面横幅素材名（`ep_event_11100_banner`） */
  banner?: string
  /** 活动背景素材名（`ep_event_11100_bg`） */
  background?: string
  /** 活动图标素材名（`ep_event_11100_icon`） */
  icon?: string
  /** 活动标题字素材名（`zs_11100_title_logo_lang`） */
  titleLogo?: string
  /** 篇目 id（小写）→ 逐篇插图素材名（`stev_01_01` → `ep_event01_01`） */
  stories: Record<string, string>
}

/** 行内键前缀：`ActivityStory.111000201.4`（主题 id 5 位 + `02` + 两位序号） */
const STORY_KEY_RE = /^ActivityStory\.(\d{5})\d{2}(\d{2})\.\d+$/
/** 行内键前缀：`ActivityStoryChapter.2010102.1` */
const CHAPTER_KEY_RE = /^ActivityStoryChapter\.(\d{5})\d{2}\.\d+$/
/** 脚本 id：`STev_01_01`（捕获期次号与篇号） */
const SCRIPT_ID_RE = /^STev_(\d+)_(\d+)/i

/** 素材路径 → friendlyName（`Icon/ActivityReview/ep_event_11100_banner` → `ep_event_11100_banner`） */
function friendlyName(path: string): string {
  const i = path.lastIndexOf('/')
  return i >= 0 ? path.slice(i + 1) : path
}

/**
 * 扫一遍解包数据目录，找出 `ActivityStory` / `ActivityStoryChapter` 两张表并拼成对照表。
 *
 * 表可能落在 `data2/*.bin`（哈希名）或 `data2/bin/*.bytes`（表名）两处，
 * 所以两个目录都扫；先用字节扫描粗筛（文件里有没有表键前缀），命中才真解析——
 * 256 个哈希 bin 全量解析太慢，粗筛后通常只剩个位数候选。
 *
 * 目录里没有这两张表时返回 `null`（数据包照样能用，只是活动期次没有卡面图）。
 */
export function buildActivityThemes(dataDir: string): ActivityTheme[] | null {
  // JSON 优先（云端/CI 无 .bytes），本地解包只有 .bytes 时退回扫哈希 bin
  const fromJson = collectJsonRows(dataDir)
  const rows = fromJson ?? collectBytesRows(dataDir)
  if (rows === null || rows.length === 0) return null
  return assembleThemes(rows)
}

// JSON 源：两张活动表的字符串值，消费方只认字符串内容
function collectJsonRows(dataDir: string): string[][] | null {
  const story = loadActivityStoryStrings(dataDir)
  const chapter = loadActivityChapterStrings(dataDir)
  if (story === null && chapter === null) return null
  return [...(story ?? []), ...(chapter ?? [])]
}

// .bytes 源：扫解包根与 bin/ 下的数值表，挑出含 ActivityStory 的两张
function collectBytesRows(dataDir: string): string[][] | null {
  const files = collectTableFiles(dataDir)
  if (files.length === 0) return null
  const rows: string[][] = []
  for (const file of files) {
    const buf = readFileSync(file)
    if (!buf.includes('ActivityStory')) continue
    try {
      for (const rec of parseTableBytes(buf, file).rows.map(rowToRecord)) {
        rows.push(Object.values(rec).filter((v): v is string => typeof v === 'string'))
      }
    } catch {
      // 不是数值表容器（JSON 文本表等）——活动对照表只在数值表里，跳过
      continue
    }
  }
  return rows
}

// 行字符串 → 对照表，.bytes 与 JSON 共用这段判定逻辑
function assembleThemes(rows: string[][]): ActivityTheme[] | null {
  /** 主题 id → 期次（从脚本 id 取） */
  const periodByTheme = new Map<string, number>()
  /** 主题 id → 篇目 id → 逐篇插图 */
  const imagesByTheme = new Map<string, Record<string, string>>()
  /** 主题 id → 素材 */
  const assetsByTheme = new Map<string, { banner?: string; background?: string; icon?: string; titleLogo?: string }>()
  /** 上一行的篇目 id（表里还带着上一行的 id，去重靠它） */
  let prevScript: string | undefined

  for (const strings of rows) {
    const storyKey = strings.map((s) => STORY_KEY_RE.exec(s)).find((m) => m !== null)
    const chapterKey = strings.map((s) => CHAPTER_KEY_RE.exec(s)).find((m) => m !== null)

    if (storyKey !== null && storyKey !== undefined) {
      const themeId = storyKey[1]
      // 行内有两个脚本 id：本行的（f10/f20）与**上一行的**（f17，链式字段）。
      // 去掉与上一行相同的那一个，剩下的才是本行的篇目。
      const candidates = strings.filter((s) => /^STev_/i.test(s) && s !== prevScript)
      const script = candidates[0]
      if (script !== undefined) {
        prevScript = script
        const m = SCRIPT_ID_RE.exec(script)
        if (m !== null && !periodByTheme.has(themeId)) periodByTheme.set(themeId, Number(m[1]))
        const image = strings.find((v) => v.startsWith('Icon/ActivityStory/'))
        if (image !== undefined) {
          let bag = imagesByTheme.get(themeId)
          if (bag === undefined) {
            bag = {}
            imagesByTheme.set(themeId, bag)
          }
          bag[script.toLowerCase()] = friendlyName(image)
        }
      }
      continue
    }

    if (chapterKey !== null && chapterKey !== undefined) {
      const themeId = chapterKey[1]
      const assets = assetsByTheme.get(themeId) ?? {}
      for (const s of strings) {
        if (!s.startsWith('Icon/ActivityReview/')) continue
        const name = friendlyName(s)
        if (name.endsWith('_banner')) assets.banner = name
        else if (name.endsWith('_bg')) assets.background = name
        else if (name.endsWith('_icon') || name.endsWith('_iconz')) assets.icon = name
        else if (name.startsWith('zs_')) assets.titleLogo = name
      }
      assetsByTheme.set(themeId, assets)
    }
  }

  if (periodByTheme.size === 0 && assetsByTheme.size === 0) return null

  const themes: ActivityTheme[] = []
  for (const [themeId, assets] of assetsByTheme) {
    const period = periodByTheme.get(themeId)
    if (period === undefined) continue
    themes.push({
      period,
      themeId,
      ...(assets.banner !== undefined ? { banner: assets.banner } : {}),
      ...(assets.background !== undefined ? { background: assets.background } : {}),
      ...(assets.icon !== undefined ? { icon: assets.icon } : {}),
      ...(assets.titleLogo !== undefined ? { titleLogo: assets.titleLogo } : {}),
      stories: imagesByTheme.get(themeId) ?? {},
    })
  }
  themes.sort((a, b) => a.period - b.period)
  return themes
}

/** 收集可能含表的文件：解包根目录的 `*.bin` 与 `bin/` 下的 `*.bytes` / `*.bin`。 */
function collectTableFiles(dataDir: string): string[] {
  const out: string[] = []
  for (const dir of [dataDir, join(dataDir, 'bin')]) {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/\.(bin|bytes)$/i.test(name)) continue
      const p = join(dir, name)
      try {
        if (!statSync(p).isFile()) continue
      } catch {
        continue
      }
      out.push(p)
    }
  }
  return out
}
