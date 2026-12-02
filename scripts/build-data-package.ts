// scripts/build-data-package.ts
// 数据包构建器——用软件内同一套解析器（lua-lexer/parser/command-ir）
// 把原始解包 Lua 组装成 docs/data-model.md 定义的数据包。
//
// 用法：
//   npm run build:data -- --lua <剧本目录> --preset <含 AvgCharacter/AvgContacts 的目录> --lang <zh_cn 文本表目录> --out <输出目录>
// 全链（解包 → 反编译 → 出包 → 验收）走 npm run pipeline。
import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'

import { buildCommands } from '../src/parse/command-ir'
import { parseLua, LuaTable } from '../src/parse/lua-parser'
import { isLuasBytes, extractIntroFromLuas } from '../src/parse/luas-strings'
import { loadChatTable, loadStoryChapterTable, loadStoryTable } from '../src/data/tables'
import { buildActivityThemes } from '../src/parse/activity-themes'
import { decodeBytes, plainText, textVariantSlots } from '../src/shared/text-rules'
import { extractDocs, encodeSearchDocs } from '../src/shared/beats'
import { indexSpeakerNames } from '../src/data/speakers'

// __PART2__

// 参数键值表：缺失的键一律读成 undefined，调用方用 ?? 兜底
function parseArgs(argv: string[]): Record<string, string | undefined> {
  const args: Record<string, string | undefined> = {}
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i] ? argv[i].replace(/^--/, '') : ''
    const value = argv[i + 1]
    if (key !== '' && value !== undefined && !value.startsWith('--')) {
      args[key] = value
      i++
    }
  }
  return args
}

// 紧凑序列化：包内体积减半、上传更小；verify-package 按语义比对不比缩进，无回归风险
function writeJson(file: string, data: unknown) {
  writeFileSync(file, JSON.stringify(data) + '\n', 'utf8')
}

const CATEGORY_BY_PREFIX: [RegExp, string][] = [
  [/^stm/i, 'mainline'],
  [/^stsp/i, 'special'],
  [/^pm/i, 'character'],
  [/^cg/i, 'cg'],
  [/^bbm/i, 'bubble'],
  [/^stev/i, 'event'],
  [/^dp/i, 'commission'],
]

function categoryOf(id) {
  for (const [re, cat] of CATEGORY_BY_PREFIX) if (re.test(id)) return cat
  return 'event'
}

function entryOf(cmds) {
  let talk = 0
  let bubble = 0
  let phone = 0
  let contactId
  for (const c of cmds) {
    if (c.cmd === 'SetTalk') talk++
    else if (c.cmd === 'SetBubble') bubble++
    else if (c.cmd === 'SetPhoneMsg' || c.cmd === 'SetPhoneMsgChoiceBegin') phone++
    else if (c.cmd === 'SetPhone' && typeof c.param[2] === 'string') contactId = c.param[2]
  }
  if (phone > 0 && talk === 0 && bubble === 0) return { entry: 'phone', contactId }
  if (phone > 0) return { entry: 'mixed', contactId }
  if (bubble > 0 && talk === 0) return { entry: 'bubble' }
  if (bubble > 0) return { entry: 'mixed' }
  return { entry: 'avg' }
}

function ownerIdOf(id) {
  const m = /^pm(\d{3})/i.exec(id)
  return m ? m[1] : undefined
}

// __PART3__

/** 全量构建期累计的「被清空的重复变体槽位」数量（进诊断）。 */
let variantDeduped = 0

function parseStoryFile(path, id, decompiledDir) {
  // unluac 反编译产物（明文 Lua）优先：字节码剧本经 _luas-reencode + unluac
  // 还原出的明文命令流与游戏明文剧本同构，parseLua 可直接消费。
  if (decompiledDir !== undefined) {
    const dp = join(decompiledDir, id + '.lua')
    if (existsSync(dp)) path = dp
  }
  const rawBuf = readFileSync(path)
  // LuaS 字节码兜底：游戏解包的 family 剧本（bbm/dp_*/cg_npc*）常是编译后的
  // Lua 5.3 chunk（签名 \x1bLua\x53），明文 parseLua 无法处理——从常量表抽标题。
  if (isLuasBytes(rawBuf)) {
    const intro = extractIntroFromLuas(rawBuf)
    const title = intro.title ?? intro.firstTalk ?? ''
    return {
      id,
      title,
      summary: '',
      episodeId: undefined,
      commands: [],
      refs: { entry: id.startsWith('bbm') ? 'bubble' : 'avg' },
      speakerIds: [],
      hasBranch: false,
      sceneHeadings: [],
    }
  }
  // 按 latin-1 读以匹配词法层的单字节模型，read utf8 会让已是真 Unicode 的字符在 decodeBytes 里变 U+FFFD
  const raw = rawBuf.toString('latin1')
  const root = parseLua(raw, id)
  const cmds = buildCommands(root)
  let title = ''
  let summary = ''
  let episodeId
  const speakerIds = new Set()
  const sceneHeadings = []
  let hasBranch = false

  for (const c of cmds) {
    if (c.cmd === 'SetIntro') {
      episodeId = typeof c.param[0] === 'string' ? c.param[0] : undefined
      title = plainText(decodeBytes(c.param.text(2)))
      summary = plainText(decodeBytes(c.param.text(3)))
    } else if (c.cmd === 'SetSceneHeading') {
      sceneHeadings.push({
        time: plainText(decodeBytes(c.param.text(0))),
        month: plainText(decodeBytes(c.param.text(1))),
        date: plainText(decodeBytes(c.param.text(2))),
        place: plainText(decodeBytes(c.param.text(3))),
      })
    } else if (c.cmd === 'SetTalk' || c.cmd === 'SetBubble' || c.cmd === 'SetPhoneMsg') {
      const spk = c.param[1]
      if (typeof spk === 'string' && /^avg\d+_/i.test(spk)) speakerIds.add(spk)
    }
    if (/Choice/.test(c.cmd)) hasBranch = true
  }

  const commands = cmds.map((c) => ({ cmd: c.cmd, param: [...c.param].map(deepDecode) }))
  const deduped = dedupeTextVariants(commands)
  if (deduped > 0) variantDeduped += deduped

  return {
    id,
    title,
    summary,
    episodeId,
    commands,
    refs: entryOf(cmds),
    speakerIds: [...speakerIds],
    hasBranch,
    sceneHeadings,
  }
}

/**
 * 台词变体去重：与中文女版完全同文的变体槽位清空。
 * 空串在游戏里就是「回退到上一级」的语义，所以清空不改变任何偏好组合下的取词结果，
 * 只是让包里同一句话不再存四份。返回清空的槽位数量。
 */
function dedupeTextVariants(commands) {
  let cleared = 0
  for (const c of commands) {
    if (c.cmd !== 'SetTalk' && c.cmd !== 'SetPhoneMsg' && c.cmd !== 'SetBubble') continue
    const [iCNF, iCNM, iJPF, iJPM] = textVariantSlots(c.cmd)
    const base = c.param[iCNF]
    if (typeof base !== 'string' || base === '') continue
    for (const i of [iCNM, iJPF, iJPM]) {
      if (c.param[i] === base) {
        c.param[i] = ''
        cleared++
      }
    }
  }
  return cleared
}

/** 深度解码：\ddd 转义产生的单字节串 → UTF-8（幂等，对已是真文本的字符串无影响）。 */
function deepDecode(v) {
  if (typeof v === 'string') return decodeBytes(v)
  if (v instanceof LuaTable) return [...v].map(deepDecode)
  return v
}

function loadPresetRecords(file) {
  let text = readFileSync(file, 'latin1')
  // 兼容 `local X = {...}` + `return X` 包装的预设文件
  if (/^\s*local\s+[A-Za-z_]\w*\s*=/m.test(text)) {
    text = text
      .replace(/^\s*local\s+[A-Za-z_]\w*\s*=/, '')
      .replace(/\breturn\s+[A-Za-z_]\w*\s*$/, '')
  }
  const root = parseLua(text, basename(file))
  if (root instanceof LuaTable) return [...root].filter((r) => r instanceof LuaTable)
  return []
}

// __PART4__

// AvgCharacter 有两条空名记录，靠 surfix 区分角色（运行时取名只读 name，空名 = 不画名牌）：
// surfix「旁白」是剧本里的 id "0"，surfix「玩家」是 id "1"。不归类的话两套 id 都会渲染空白说话人。
function buildSpeakers(presetDir) {
  if (presetDir === undefined) return null
  try {
    const records = loadPresetRecords(join(presetDir, 'AvgCharacter.lua'))
    const names = {}
    const narrationIds = []
    const talkIds = []
    for (const r of records) {
      const id = r.get('id')
      const name = r.get('name')
      if (typeof id !== 'string' || typeof name !== 'string') continue
      const decoded = decodeBytes(name)
      names[id] = decoded
      if (decoded !== '') continue
      const surfix = r.get('surfix')
      const surfixText = typeof surfix === 'string' ? decodeBytes(surfix) : ''
      if (surfixText === '旁白') narrationIds.push(id)
      else if (surfixText === '玩家') talkIds.push(id)
    }
    return {
      names,
      narrationIds,
      // 引擎取名对 avg3_100（女）/ avg3_101（男）都返回玩家昵称
      player: {
        speakerIds: ['avg3_100', 'avg3_101'],
        talkIds,
        defaultName: '主角',
        placeholders: ['==PLAYER_NAME=='],
      },
    }
  } catch {
    return null
  }
}

// AvgCharacter 原始记录（全字段）：id / name / surfix / name_bg_color / reuse / ver。
// `speakers.json` 只保留运行时最小契约（id → 显示名 + 旁白/玩家归类），映射页要展示复用关系（reuse）与名牌底色（name_bg_color），所以另存一份 `avg-character.json`。
// 两份不合并：speakers 是阅读器契约，avg-character 是查表资料。
function buildAvgCharacter(presetDir) {
  if (presetDir === undefined) return null
  try {
    const records = loadPresetRecords(join(presetDir, 'AvgCharacter.lua'))
    const out = []
    for (const r of records) {
      const id = r.get('id')
      if (typeof id !== 'string' || id === '') continue
      const rec: { id: string; name?: string; surfix?: string; nameBgColor?: string; reuse?: string; ver?: string } = { id }
      const name = r.get('name')
      if (typeof name === 'string') rec.name = decodeBytes(name)
      const surfix = r.get('surfix')
      if (typeof surfix === 'string') rec.surfix = decodeBytes(surfix)
      const bg = r.get('name_bg_color')
      if (typeof bg === 'string') rec.nameBgColor = bg
      const reuse = r.get('reuse')
      if (typeof reuse === 'string') rec.reuse = reuse
      const ver = r.get('ver')
      if (typeof ver === 'string') rec.ver = ver
      out.push(rec)
    }
    return out.length > 0 ? out : null
  } catch {
    return null
  }
}

/**
 * ==SEXn== 性别代词表（AvgUIText.SEX）：每条是 { 女主词, 男主词 } 两字符串（不是嵌套语言槽数组，
 * 按嵌套数组取会把 21 条全解成空串，阅读器只剩 TА 兜底）。
 */
function buildSexWords(presetDir) {
  if (presetDir === undefined) return null
  try {
    let text = readFileSync(join(presetDir, 'AvgUIText.lua'), 'latin1')
    if (/^\s*local\s+[A-Za-z_]\w*\s*=/m.test(text)) {
      text = text.replace(/^\s*local\s+[A-Za-z_]\w*\s*=/, '').replace(/\breturn\s+[A-Za-z_]\w*\s*$/, '')
    }
    const root = parseLua(text, 'AvgUIText.lua')
    const sex = root instanceof LuaTable ? root.get('SEX') : null
    if (!(sex instanceof LuaTable)) return null
    const words = {}
    const keys = ['==SEX==']
    for (let i = 1; i <= 22; i++) keys.push(`==SEX${i}==`)
    for (const key of keys) {
      const entry = sex.get(key)
      if (!(entry instanceof LuaTable)) continue
      const vals = [...entry].filter((x): x is string => typeof x === 'string' && x !== '')
      const female = vals[0] !== undefined ? decodeBytes(vals[0]) : ''
      const male = vals[1] !== undefined ? decodeBytes(vals[1]) : female
      if (female === '' && male === '') continue
      // 裸 ==SEX== 在占位符层是 ph.SEX（n 为空串），带编号的是 ph.SEX<n>
      words[key === '==SEX==' ? '' : key.slice(5, -2)] = { female, male }
    }
    return Object.keys(words).length > 0 ? { words } : null
  } catch {
    return null
  }
}

function buildContacts(presetDir) {
  if (presetDir === undefined) return null
  try {
    const records = loadPresetRecords(join(presetDir, 'AvgContacts.lua'))
    const contacts = []
    for (const r of records) {
      const id = r.get('id')
      if (id === null) continue
      // 字段两种形态：新版 unluac 产物是单个转义字符串；旧 sample 是 {"值", ""} 表。
      const firstOf = (v) => {
        if (typeof v === 'string') return decodeBytes(v)
        if (v instanceof LuaTable && typeof v[0] === 'string') return decodeBytes(v[0])
        return ''
      }
      const numericId = Number(id)
      contacts.push({
        id: String(id),
        kind: Number.isFinite(numericId) && numericId >= 900 ? 'group' : 'character',
        name: firstOf(r.get('name')),
        signature: firstOf(r.get('signature')),
        landmark: firstOf(r.get('landmark')),
        speakerIds: Number.isFinite(numericId) && numericId < 900 ? ['avg1_' + numericId] : [],
      })
    }
    return contacts
  } catch {
    return null
  }
}

function buildCollections(refs) {
  const kindOf = (cat) => (cat === 'special' ? 'mainline' : cat === 'bubble' ? 'battle-bubble' : cat)
  const byKind = new Map()
  for (const ref of refs) {
    const k = kindOf(ref.category)
    const list = byKind.get(k) ?? []
    list.push(ref)
    byKind.set(k, list)
  }
  const collections = []
  let order = 0
  for (const [kind, list] of byKind) {
    const groups = new Map()
    for (const ref of list) {
      const gid =
        kind === 'mainline'
          ? // 章号 = `stm` 后**恰好两位**数字（stm01…stm09）。STm10001_* 这类是
            // 特别篇（story.bytes 里 f3=11 → StoryChapter.11「特别篇」），若按
            // \d{2} 宽松匹配会把 10001 抓成章「10」，凭空多出一个第 10 章卡
            // （2026-10-27 用户发现主线 12 张章卡的原因）。
            /^stm(\d{2})(?!\d)/i.exec(ref.id)
            ? /^stm(\d{2})(?!\d)/i.exec(ref.id)![1]
            : ref.category === 'special' || /^stm/i.test(ref.id)
              ? 'sp'
              : '00'
          : kind === 'character'
            ? (ref.ownerId ?? 'other')
            : 'all'
      const g = groups.get(gid) ?? { id: gid, title: gid === 'all' ? '全部' : gid, order: 0, stories: [] }
      g.stories.push(ref)
      groups.set(gid, g)
    }
    collections.push({
      id: kind,
      kind,
      title: kind,
      order: order++,
      grouping: kind === 'mainline' ? 'chapter' : 'flat',
      groups: [...groups.values()].map((g, i) => ({ ...g, order: i })),
      storyCount: list.length,
    })
  }
  return collections
}

const diagnostics0 = []

// ---------- 数值表（.bytes / JSON 双源，见 src/data/tables.ts） ----------
// 已切换到通用解析器 src/core/parse/table-bytes.ts（自动探测 A-key/A-nokey/B-strkey/C-u64key
// 四种行布局，头部按版本串长动态定位行区起点），覆盖新旧两代全部 369 张表（738/738 验证通过）。
// 布局说明详见该模块头注释；此处仅保留表名定位辅助。

// 读取 Story 表（本地 story.bytes 或 ss-data 的 Story.json）：字段语义由 src/data/tables.ts 按名字归一，改版时字段号移位不影响消费侧
function decodeStoryTable(dataDir) {
  if (dataDir === undefined) return null
  const loaded = loadStoryTable(dataDir)
  if (loaded === null) {
    diagnostics0.push({ level: 'warn', code: 'STORY_TABLE_NOT_FOUND', message: '未找到 story 表（--data 应指向含 bin/story.bytes 或 Story.json 的目录），主线线路图跳过' })
    return null
  }
  console.log(`Story 表：${loaded.rows.length} 行（${loaded.format} · ${loaded.file}）`)
  return loaded.rows
}

// 读取 Chat 表（chat.bytes 或 Chat.json）：同一 AVGId 的多行为不同分段，联系人映射取首个分段
function decodeChatTable(dataDir) {
  const result = new Map()
  if (dataDir === undefined) return result
  const loaded = loadChatTable(dataDir)
  if (loaded === null) {
    diagnostics0.push({ level: 'warn', code: 'CHAT_TABLE_NOT_FOUND', message: '未找到 chat 表（--data 应指向含 bin/chat.bytes 或 Chat.json 的目录），pm 联系人映射回退为文件名猜测' })
    return result
  }
  for (const row of loaded.rows) {
    const avg = row.AVGId
    if (typeof avg !== 'string' || !avg.startsWith('PM') || result.has(avg.toLowerCase())) continue
    result.set(avg.toLowerCase(), {
      contactId: String(row.AddressBookId ?? ''),
      groupSeq: typeof row.AVGGroupId === 'string' ? row.AVGGroupId : undefined,
      unlockCond: row.TriggerCond,
      unlockParam: typeof row.TriggerCondParam === 'string' ? row.TriggerCondParam : undefined,
    })
  }
  console.log(`Chat 表：${loaded.rows.length} 行 / ${result.size} 个 pm 会话（${loaded.format}）`)
  return result
}

/**
 * 主线线路图数据（官方布局驱动）：
 * - 列/车道/列时间全部来自游戏 UI 预制体（goChapter_N.prefab）与 ts 表官方公式：
 *   · 列容器名 = 时间戳索引 i，列时间 = ts(curChapter*100 + i)（ChapterLineCtrl.RefreshTimeStamp）
 *   · 卡片 = goGrid 子节点名（avgId），顺序 = 列内车道（自上而下）
 *   · 不在 prefab 列内的行（终局/分支变体）= 叠父卡小卡（BranchRoot 渲染）
 * - curChapter 映射：表 ch7（特别篇 6.5）= 65（ts 6501-6512），其余 = 章号
 * - 无官方布局的章（特别篇 prefab 缺失）回退 f9 分组 + 拓扑深度算法
 */
function buildMainlineTopo(langDir, dataDir, refs, sceneHeads, layoutPath) {
  // 名字匹配不能靠大小写：ss-data 是 PascalCase 而 Linux/Vercel 文件系统区分大小写
  let langIndex: Map<string, string> | null = null
  const resolveLang = (name: string): string | null => {
    if (langIndex === null) {
      langIndex = new Map()
      try {
        for (const f of readdirSync(langDir)) langIndex.set(f.toLowerCase(), f)
      } catch {
        return null
      }
    }
    return langIndex.get(name.toLowerCase()) ?? null
  }
  const readJson = (name) => {
    try {
      const hit = resolveLang(name)
      if (hit === null) return null
      return JSON.parse(readFileSync(join(langDir, hit), 'utf8'))
    } catch {
      return null
    }
  }
  const story = readJson('story.json') ?? {}
  const ts = readJson('storychaptertimestamp.json') ?? {}
  const chap = readJson('storychapter.json') ?? {}
  // 读时间戳文本：tsId → 「雾月 千塔日 13:10」
  const tsOf = (id) => {
    const v = ts['StoryChapterTimeStamp.' + id + '.1']
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  // 时间键即行 Id（ts 表按 curChapter*100+i 组织），旧版独立的「时间映射键」列已在改版中删除
  const tsIdOf = (r) => r.Id
  const rows = decodeStoryTable(dataDir)
  if (rows === null || rows.length === 0) return null
  // 选章卡竖版章节图（storychapter.bytes f8=Icon/MapChapter/chapter_stage_XX）→ 取末段名，
  // 从 api.ennead.cc/stella/assets/<名>.png 加载（文件名保留原大小写，如 chapter_stage_SP1）
  const chapterImage = new Map()
  // 关卡预览横幅（storychapter.bytes f9=UI/big_sprites/banner_avg_chapterXX）→ 线路图节点预览图，
  // 按章取图（09-01-d 关特用 banner_avg_chapter9_ed，前端特判）
  const chapterBanner = new Map()
  const scLoaded = loadStoryChapterTable(dataDir)
  if (scLoaded !== null) {
    for (const row of scLoaded.rows) {
      if (typeof row.ChapterIcon === 'string' && row.ChapterIcon !== '') chapterImage.set(row.Id, row.ChapterIcon.split('/').pop())
      if (typeof row.BannerIcon === 'string' && row.BannerIcon !== '') chapterBanner.set(row.Id, row.BannerIcon.split('/').pop())
    }
  }
  let officialLayout = null
  if (layoutPath !== undefined) {
    try {
      officialLayout = JSON.parse(readFileSync(layoutPath, 'utf8'))
    } catch {
      diagnostics0.push({ level: 'warn', code: 'LAYOUT_READ_FAILED', message: '官方布局文件读取失败，全部章节回退推算布局' })
    }
  }

  const scriptToRow = new Map(rows.map((r) => [r.StoryId, r]))
  const byChapter = new Map()
  for (const r of rows) byChapter.set(r.Chapter, [...(byChapter.get(r.Chapter) ?? []), r])

  // 篇目 id 大小写不敏感匹配：hash 还原的第二批剧本 id 是大写原样（STm04_01/STsp_07_01），
  // 早期命名批是小写（stm01_01）——查存在性用小写键，取值回真实 id（阅读路由按包内 id 精确取文）
  const refIdByLower = new Map(refs.map((r) => [r.id.toLowerCase(), r.id]))
  const chapters = [...byChapter.keys()].sort((a, b) => a - b).map((ch) => {
    const list = byChapter.get(ch)
    const children = new Map()
    for (const r of list) {
      for (const p of r.ParentStoryId) {
        if (scriptToRow.has(p)) children.set(p, [...(children.get(p) ?? []), r])
      }
    }
    // depth：起点最长路分层（表序无环）
    const depthMemo = new Map()
    const depthOf = (r) => {
      if (depthMemo.has(r.StoryId)) return depthMemo.get(r.StoryId)
      depthMemo.set(r.StoryId, 0) // 环保护
      let d = 0
      for (const p of r.ParentStoryId) {
        const pr = scriptToRow.get(p)
        if (pr !== undefined) d = Math.max(d, depthOf(pr) + 1)
      }
      depthMemo.set(r.StoryId, d)
      return d
    }
    // lane：非 BE 孩子围绕父车道按序展开；多父（汇合）取父车道均值为中心再展开；
    // IsBranch(BE/终局) 不占车道，但也记 lane（=父 lane），否则其孩子会因父未定位而全部落到 0 重叠
    const laneMemo = new Map()
    const beByParent = new Map()
    const walk = (r, lane) => {
      if (laneMemo.has(r.StoryId)) return
      laneMemo.set(r.StoryId, lane)
      const kids = children.get(r.StoryId) ?? []
      const lanesKids = kids.filter((k) => k.IsBranch === false)
      const bes = kids.filter((k) => k.IsBranch === true)
      bes.forEach((b) => {
        if (laneMemo.has(b[2]) === false) laneMemo.set(b[2], lane)
      })
      // 2 分叉 → 紧凑居中（-0.5/+0.5，两卡紧挨、中间不空道——前后汇合的分支没有「中间独立条」）；
      // 3 条及以上 → 居中分布（-1/0/+1，中间一条独立）
      const offsets =
        lanesKids.length === 2
          ? [-0.5, 0.5]
          : lanesKids.map((_, i) => i - Math.floor((lanesKids.length - 1) / 2))
      lanesKids.forEach((c, i) => {
        // 等该子节点的全部父节点都定位后：多父以父车道均值为中心，单父以父车道为基准，再按子序展开
        if (c.ParentStoryId.every((p) => scriptToRow.has(p) === false || laneMemo.has(p))) {
          const pl = c.ParentStoryId.map((p) => laneMemo.get(p)).filter((v) => v !== undefined)
          const center = pl.length > 0 ? pl.reduce((s, v) => s + v, 0) / pl.length : lane
          walk(c, center + offsets[i])
        }
      })
      if (bes.length > 0) beByParent.set(r.StoryId, bes)
    }
    const roots = list.filter((r) => r.ParentStoryId.length === 0).sort((a, b) => Number(a.EnterMethod ?? 0) - Number(b.EnterMethod ?? 0) || a.row - b.row)
    for (const root of roots) walk(root, 0)
    for (const r of list) {
      depthOf(r)
      walk(r, 0)
    }
    // BT 战斗节点 → 战斗气泡脚本：优先从节点自己的脚本名推（BAm09_BT01 → bbm09_bt01，
    // BAm10001_BT01 → bbm10001_bt01）；推不出再按章号回退。章号算术对特别篇/完结篇会错位
    // （STm10001 属第 11 个表项，按 ch-1 算成 bbm10_bt01，战斗气泡全部失联）。
    const bbmCh = ch <= 6 ? String(ch).padStart(2, '0') : ch === 7 ? '06x5' : String(ch - 1).padStart(2, '0')
    const toNode = (r, depth, lane) => {
      const code = typeof story[r.Index] === 'string' ? story[r.Index] : String(r.Id)
      // 关卡介绍：story 表该键同组 .2 字段（一句话简介，如「这是一朵终将燃起的火。」）
      const base = typeof r.Index === 'string' ? r.Index.replace(/\.\d+$/, '') : ''
      const desc = base !== '' && typeof story[base + '.2'] === 'string' ? story[base + '.2'] : undefined
      const sid = r.StoryId !== undefined ? lowerScriptId(r.StoryId) : undefined
      let storyId = sid !== undefined ? refIdByLower.get(sid) : undefined
      if (storyId === undefined && r.IsBattle === true) {
        // BT 战斗：表内 StoryId 与脚本名不一致，按脚本名前缀换成 bbm 匹配（BAm09_BT01 → bbm09_bt01）
        const bt = code.toLowerCase()
        const cands = []
        if (typeof r.StoryId === 'string' && /^bam/i.test(r.StoryId)) cands.push(lowerScriptId(r.StoryId).replace(/^bam/, 'bbm'))
        if (bt.startsWith('bt')) cands.push('bbm' + bbmCh + '_' + bt)
        for (const cand of cands) {
          if (refIdByLower.has(cand)) {
            storyId = refIdByLower.get(cand)
            break
          }
        }
      }
      const title = typeof story[r.Title] === 'string' ? story[r.Title] : ''
      return {
        script: r.StoryId ?? String(r.Id),
        storyId,
        code,
        title,
        desc,
        banner: chapterBanner.get(ch),
        kind: r.IsBattle === true ? 'battle' : title.startsWith('追忆') ? 'memory' : 'story',
        // 展示时间 = 节点自己的实际时间（own ts 行优先）；只有自己没有时才借用 f3 映射的排序时间
        time: tsOf(tsIdOf(r)) ?? (sid !== undefined ? sceneHeads.get(sid) : undefined),
        depth: depth ?? 0,
        lane: lane ?? 0,
      }
    }
    const beScripts = new Set([...beByParent.values()].flat().map((r) => r.StoryId ?? String(r.Id)))

    // 官方布局：列容器名=时间戳索引，goGrid 子节点顺序=车道；curChapter 映射（特别篇 6.5=65）
    const curCh = ch === 7 ? 65 : ch
    const official = officialLayout !== null ? officialLayout[String(curCh)] : null
    if (official !== null && official !== undefined) {
      const colNames = Object.keys(official).sort((a, b) => Number(a) - Number(b))
      const colIndexOf = new Map(colNames.map((n, i) => [n, i]))
      const officialScripts = new Set(colNames.flatMap((n) => official[n].map((c) => c.id)))
      // 车道 = 列内按关卡编号（code）排序后居中——「A 上、B 中、C 下」由上到下；
      // 排序键：数字前缀数值序（01A < 02A < 12），纯数字在前，字母战斗卡（BT01）在后，script 兜底
      const codeOf = new Map<string, string>()
      for (const r of rows) {
        const script = r.StoryId
        if (typeof script !== 'string') continue
        const rawCode = r.Index
        const text = story[String(rawCode)]
        codeOf.set(script, typeof text === 'string' ? text : String(r.Id))
      }
      // 排序键固定为元组：数字前缀组、数值前缀、code、script
      const codeSortKey = (script: string): [number, number, string, string] => {
        const code = codeOf.get(script) ?? script
        const m = /^\d+/.exec(code)
        return [m ? 0 : 1, m ? Number(m[0]) : 0, code, script]
      }
      const laneByScript = new Map<string, number>()
      const initialLane = new Map<string, number>() // 列内居中展开位（分叉成员的锚）
      const colOfScript = new Map<string, number>() // script → 官方列 index
      const colIds = new Map<number, string[]>() // colIdx → code 序卡（上→下）
      for (const colName of colNames) {
        const ci = colIndexOf.get(colName)!
        const sorted = official[colName].map((c) => c.id).sort((a, b) => {
          const ka = codeSortKey(a)
          const kb = codeSortKey(b)
          return ka[0] - kb[0] || ka[1] - kb[1] || String(ka[2]).localeCompare(String(kb[2])) || String(ka[3]).localeCompare(String(kb[3]))
        })
        colIds.set(ci, sorted)
        sorted.forEach((s, laneIdx) => {
          const lane = laneIdx - (sorted.length - 1) / 2
          laneByScript.set(s, lane)
          initialLane.set(s, lane)
          colOfScript.set(s, ci)
        })
      }
      // 迭代对齐：1:1 延续卡（父单子）向父车道对齐（分支长链拉成水平线）；分叉成员
      // （父有多子）保持初始展开位（上/中/下，如 ch6 的 02A/02B/02C）；多父（汇合）取父均值。
      // 同列严格递增约束（保序投影，保证无重叠）。
      const parentsOfScript = new Map<string, string[]>()
      for (const r of list) if (r.StoryId !== undefined) parentsOfScript.set(r.StoryId, r.ParentStoryId)
      const childrenOfScript = new Map<string, string[]>()
      for (const [s, ps] of parentsOfScript) {
        for (const p of ps) childrenOfScript.set(p, [...(childrenOfScript.get(p) ?? []), s])
      }
      // 分叉成员：父有多子的卡（参与分叉组对称排布，主链拉直跳过其所在纯分叉列）
      const forkMembers = new Set<string>()
      for (const kids of childrenOfScript.values()) {
        if (kids.length > 1) for (const k of kids) forkMembers.add(k)
      }
      // 短支锁定：父多子 + 唯一子是汇合点（该子有多父）→ 分叉后立即汇合，
      // 保持对称居中的展开位置（两条线汇合时就该居中紧挨），不参与延续对齐
      const lockedShortBranch = new Set<string>()
      for (const [s, ps] of parentsOfScript) {
        if (ps.length !== 1) continue
        const p = ps[0]
        if ((childrenOfScript.get(p) ?? []).length < 2) continue
        const kids = childrenOfScript.get(s) ?? []
        if (kids.length === 1 && (parentsOfScript.get(kids[0])?.length ?? 0) > 1) lockedShortBranch.add(s)
      }
      for (let pass = 0; pass < 6; pass++) {
        for (const ci of [...colIds.keys()].sort((a, b) => a - b)) {
          const ids = colIds.get(ci)!
          const wants = ids.map((s) => {
            if (lockedShortBranch.has(s)) return laneByScript.get(s)!
            const ps = (parentsOfScript.get(s) ?? []).filter((p) => laneByScript.has(p))
            if (ps.length === 0) return laneByScript.get(s)!
            if (ps.length === 1) {
              const p = ps[0]
              // 分叉成员（父有多子）保持展开位；1:1 延续才对齐父车道
              return (childrenOfScript.get(p)?.length ?? 1) > 1 ? initialLane.get(s)! : laneByScript.get(p)!
            }
            return ps.reduce((acc, p) => acc + laneByScript.get(p)!, 0) / ps.length
          })
          let prev = -Infinity
          ids.forEach((s, i) => {
            const v = Math.max(wants[i], prev + 1)
            laneByScript.set(s, v)
            prev = v
          })
          for (let i = ids.length - 2; i >= 0; i--) {
            laneByScript.set(ids[i], Math.min(laneByScript.get(ids[i])!, laneByScript.get(ids[i + 1])! - 1))
          }
        }
      }
      // 主链拉直：每列 code 序第一卡（主线位）对齐到基准行，分支保持列内相对偏移。
      // 纯分叉列（列内全部是分叉成员）跳过——组对称位在拉直后按父车道重排。
      // 显示第七/八章（表 ch8/ch9）开头在第二行（用户指定），其余章维持迭代结果。
      const mainlineLane = ch === 8 || ch === 9 ? 1 : null
      if (mainlineLane !== null) {
        for (const [, ids] of colIds) {
          if (ids.every((s) => forkMembers.has(s))) continue
          const delta = mainlineLane - (laneByScript.get(ids[0]) ?? 0)
          if (delta === 0) continue
          for (const s of ids) laneByScript.set(s, (laneByScript.get(s) ?? 0) + delta)
        }
      }
      // 分叉组对称（拉直后执行，父车道已定）：按列分组（列内全部是分叉成员的纯分叉列），
      // 锚 = 组内各卡父 lane 均值，组内 code 序对称展开——n=2 → ±0.5、n=3 → -1/0/+1，
      // 组中心对齐锚（多父汇合组如 ch4 的 04A/04B/04C 锚=03A/03B 均值=02/04B 主道）。
      // 混合列（含非成员卡，如 ch10 列2 的 00b+真·终局）不重排。
      for (const [, ids] of colIds) {
        if (ids.length < 2 || !ids.every((s) => forkMembers.has(s))) continue
        const base =
          ids.map((s) => {
            const ps = (parentsOfScript.get(s) ?? []).filter((q) => laneByScript.has(q))
            if (ps.length === 0) return laneByScript.get(s)!
            return ps.reduce((acc, q) => acc + laneByScript.get(q)!, 0) / ps.length
          }).reduce((a, v) => a + v, 0) / ids.length
        const sorted = ids.slice().sort((x, y) => {
          const kx = codeSortKey(x)
          const ky = codeSortKey(y)
          return kx[0] - ky[0] || kx[1] - ky[1] || String(kx[2]).localeCompare(String(ky[2])) || String(kx[3]).localeCompare(String(ky[3]))
        })
        sorted.forEach((s, i) => laneByScript.set(s, base + (i - (sorted.length - 1) / 2)))
      }
      // 分支延续传播（组对称后）：1:1 链（唯一父→唯一子）对齐父车道，链式多遍传导——
      // 没有汇流的分支整条链保持自己车道水平（如 ch8 的 09→10→11 上道、12→13→14→15 下道）
      for (let pass = 0; pass < 4; pass++) {
        for (const ci of [...colIds.keys()].sort((x, y) => x - y)) {
          const colCards = colIds.get(ci)!
          for (const s of colCards) {
            const ps = (parentsOfScript.get(s) ?? []).filter((q) => laneByScript.has(q))
            if (ps.length === 0) continue
            if (ps.length === 1) {
              // 1:1 延续：对齐父车道
              if ((childrenOfScript.get(ps[0])?.length ?? 0) !== 1) continue // 分叉/汇合点不动
              const lu = laneByScript.get(ps[0])!
              if (laneByScript.get(s) !== lu) laneByScript.set(s, lu)
            } else if (colCards.length === 1) {
              // 单卡列的多父汇合：对齐父均值（如 ch4 的 BT01 对齐 02/04B 主道）
              const lu = ps.reduce((a, q) => a + laneByScript.get(q)!, 0) / ps.length
              if (Math.abs(laneByScript.get(s)! - lu) > 1e-9) laneByScript.set(s, lu)
            }
          }
        }
      }
      if (ch === 9) {
        // 显示第八章特调（对照游戏）：
        // ① 13A 占主道（与主链同水平）
        // ② 追忆链组（同列同 code 链，组内父链相连）：中卡与 13A 对齐，组内 = 13A-1/13A/13A+1
        // ③ B 分支链（13B→14B→15B）：放第四行（外部父 lane + 2），与追忆下行错开
        laneByScript.set('STm08_16_a', laneByScript.get('STm08_15') ?? 1)
        const chainFix = (head: string, baseScript: string, startOffset: number, crossCol = false, step = 1) => {
          const base = laneByScript.get(baseScript)
          if (base === undefined) return
          const col = colOfScript.get(head)
          let cur: string | undefined = head
          let i = 0
          while (cur !== undefined && laneByScript.has(cur)) {
            laneByScript.set(cur, base + startOffset + i * step)
            // 追忆组只沿同列走（组内）；B 链可跨列（13B→14B 中间隔追忆组列）
            const kids = (childrenOfScript.get(cur) ?? []).filter((k) => crossCol || colOfScript.get(k) === col)
            cur = kids.length === 1 ? kids[0] : undefined
            i++
          }
        }
        chainFix('STm08_07', 'STm08_06', -1) // 追忆组 1：06(主道) → 上/中/下 = 0/1/2
        chainFix('STm08_17_a', 'STm08_16_a', -1) // 追忆组 2：13A(主道) → 上/中/下 = 0/1/2
        chainFix('STm08_16_b', 'STm08_15', 2, true, 0) // B 链：13B/14B/15B 全第四行（跨列水平）
        chainFix('STm08_20', 'STm08_16_a', 0, true, 0) // 14A 及其下游（BT03/15A）与 13A 同道
      }

      const nodeByScript = new Map()
      const nodes = []
      for (const colName of colNames) {
        for (const entry of official[colName]) {
          const r = scriptToRow.get(entry.id)
          if (r === undefined) {
            diagnostics0.push({ level: 'warn', code: 'LAYOUT_ROW_UNKNOWN', message: `章 ${ch} 列 ${colName}: prefab 卡 ${entry.id} 不在 Story 表` })
            return
          }
          const node = toNode(r, colIndexOf.get(colName), laneByScript.get(entry.id) ?? 0)
          nodes.push(node)
          nodeByScript.set(node.script, node)
        }
      }
      // 不在官方列的行（终局/分支变体）→ 叠父卡小卡
      const extras = list.filter((r) => officialScripts.has(r.StoryId ?? String(r.Id)) === false)
      for (const r of extras) {
        const parent = r.ParentStoryId.find((p) => nodeByScript.has(p))
        if (parent !== undefined) {
          const nodeByP = nodeByScript.get(parent)
          nodeByP.be = [...(nodeByP.be ?? []), toNode(r, nodeByP.depth, nodeByP.lane)]
        } else {
          diagnostics0.push({ level: 'warn', code: 'LAYOUT_ROW_UNATTACHED', message: `章 ${ch}: ${r.StoryId ?? r.Id} 不在官方布局且父节点均未上卡，丢弃` })
        }
      }
      // edges：父在官方卡内
      const edges = []
      for (const r of list) {
        const target = r.StoryId ?? String(r.Id)
        if (nodeByScript.has(target) === false) continue
        for (const p of r.ParentStoryId) {
          if (nodeByScript.has(p)) edges.push({ from: p, to: target })
        }
      }
      // 列时间 = 官方公式 ts(curChapter*100 + 列号)；缺 → 就近邻列
      const colTimes = colNames.map((n) => {
        const t = tsOf(curCh * 100 + Number(n))
        return t !== undefined ? [t] : []
      })
      for (let i = 0; i < colTimes.length; i++) {
        if (colTimes[i].length > 0) continue
        for (let d = 1; d < colTimes.length; d++) {
          if (i - d >= 0 && colTimes[i - d].length > 0) {
            colTimes[i] = [colTimes[i - d][0]]
            break
          }
          if (i + d < colTimes.length && colTimes[i + d].length > 0) {
            colTimes[i] = [colTimes[i + d][0]]
            break
          }
        }
      }
      return {
        chapter: ch,
        label: typeof chap['StoryChapter.' + ch + '.1'] === 'string' ? chap['StoryChapter.' + ch + '.1'] : '第 ' + ch + ' 章',
        name: typeof chap['StoryChapter.' + ch + '.2'] === 'string' ? chap['StoryChapter.' + ch + '.2'] : '',
        era: typeof chap['StoryChapter.' + ch + '.3'] === 'string' ? chap['StoryChapter.' + ch + '.3'] : '',
        image: chapterImage.get(ch),
        nodes,
        edges,
        colTimes,
      }
    }

    // 兜底（无官方布局的章）：f9 分组 + 拓扑深度推算
    const nonBe = list.filter((r) => beScripts.has(r.StoryId ?? String(r.Id)) === false)
    const colSeq = (() => {
      const m = new Map()
      const keyOf = (r) => r.StoryId ?? String(r.Id)
      const colKeyOf = (r) => (typeof r.ConditionId === 'string' && r.ConditionId !== '' ? r.ConditionId.replace(/_[a-z]$/, '') : '\u2605' + keyOf(r))
      const timeOf = (r) => tsOf(tsIdOf(r)) ?? (r.StoryId !== undefined ? sceneHeads.get(r.StoryId.toLowerCase()) : undefined)
      const groups = new Map()
      for (const r of nonBe) {
        const ck = colKeyOf(r)
        const g = groups.get(ck) ?? []
        g.push(r)
        groups.set(ck, g)
      }
      // 列序 = 组内最大拓扑深度（父子链即游戏列序；战斗组取分叉行深度），无链（特别篇）回退表序
      const colTimes = [...groups.values()]
        .map((g) => ({ rows: g, depth: Math.max(...g.map((r) => depthMemo.get(r.StoryId) ?? 0)) }))
        .sort((a, b) => a.depth - b.depth || a.rows[0].row - b.rows[0].row)
        .map((g, i) => {
          g.rows.forEach((r) => m.set(keyOf(r), i))
          for (const r of g.rows) {
            const t = timeOf(r)
            if (t !== undefined) return [t]
          }
          return []
        })
      return { cols: m, colTimes }
    })()
    const nodes = nonBe.map((r) => {
      const node = toNode(r, colSeq.cols.get(r.StoryId ?? String(r.Id)), laneMemo.get(r.StoryId) ?? 0)
      const bes = beByParent.get(r.StoryId)
      return bes !== undefined ? { ...node, be: bes.map((b) => toNode(b, node.depth, node.lane)) } : node
    })
    // 列内去重叠：同列节点按 lane 排序后，间距不足 1 行（卡高 58px < 行距 75px）的依次下推
    // （分叉+战斗同列时三卡各占一整行；2 分叉紧凑 ±0.5 间距恰 1.0 行不触发）
    const byCol = new Map()
    for (const n of nodes) byCol.set(n.depth, [...(byCol.get(n.depth) ?? []), n])
    for (const arr of byCol.values()) {
      arr.sort((a, b) => a.lane - b.lane || (a.storyId ?? '').localeCompare(b.storyId ?? ''))
      for (let i = 1; i < arr.length; i++) {
        if (arr[i].lane - arr[i - 1].lane < 1) arr[i].lane = arr[i - 1].lane + 1
      }
    }
    const nodeByScript = new Map(nodes.map((n) => [n.script, n]))
    const edges = []
    for (const r of list) {
      const target = r.StoryId ?? String(r.Id)
      if (nodeByScript.has(target) === false) continue
      for (const p of r.ParentStoryId) {
        if (nodeByScript.has(p)) edges.push({ from: p, to: target })
      }
    }
    // 列时间胶囊数组按列号补齐
    const maxCol = nodes.reduce((mx, n) => Math.max(mx, n.depth), -1)
    const colTimes = []
    for (let i = 0; i <= maxCol; i++) colTimes.push(colSeq.colTimes[i] ?? [])
    // 每列必有时间：无数据源时间的列（战斗关，无 ts 无剧本）沿时间轴就近取邻列时间（左优先，章首取右）
    for (let i = 0; i < colTimes.length; i++) {
      if (colTimes[i].length > 0) continue
      for (let d = 1; d < colTimes.length; d++) {
        if (i - d >= 0 && colTimes[i - d].length > 0) {
          colTimes[i] = [colTimes[i - d][0]]
          break
        }
        if (i + d < colTimes.length && colTimes[i + d].length > 0) {
          colTimes[i] = [colTimes[i + d][0]]
          break
        }
      }
    }
    return {
      chapter: ch,
      label: typeof chap['StoryChapter.' + ch + '.1'] === 'string' ? chap['StoryChapter.' + ch + '.1'] : '第 ' + ch + ' 章',
      name: typeof chap['StoryChapter.' + ch + '.2'] === 'string' ? chap['StoryChapter.' + ch + '.2'] : '',
      era: typeof chap['StoryChapter.' + ch + '.3'] === 'string' ? chap['StoryChapter.' + ch + '.3'] : '',
      image: chapterImage.get(ch),
      nodes,
      edges,
      colTimes,
    }
  })
  return { chapters }
}
/** STm01_08_a → stm01_08_a（脚本 id 统一小写） */
function lowerScriptId(s) {
  return s.toLowerCase()
}

function main() {
  const args = parseArgs(process.argv)
  const outDir = args.out ?? 'data-package'
  const diagnostics = diagnostics0

  mkdirSync(join(outDir, 'stories'), { recursive: true })
  mkdirSync(join(outDir, 'catalog'), { recursive: true })

  // 联系人先建：pm 标题需要联系人名
  const contacts = buildContacts(args.preset)
  const contactName = (cid) => {
    const c = contacts !== null ? contacts.find((x) => x.id === cid) : undefined
    return c !== undefined && c.name !== '' ? c.name : cid
  }

  // Chat 表（pm → 联系人 权威映射）
  const chatMap = decodeChatTable(args.data)

  const refs = []
  const storiesForSearch = [] // 预置检索索引用（ref 元数据 + 命令流）
  const sceneHeads = new Map() // 剧本 id → 首个场景头时间文本（线路图列时间兜底源）
  if (args.lua !== undefined) {
    const files = readdirSync(args.lua).filter((f) => /\.lua(\.txt)?$/i.test(f))
    for (const f of files) {
      const id = f.replace(/\.lua(\.txt)?$/i, '')
      try {
        const s = parseStoryFile(join(args.lua, f), id, args.decompiled)
        const isPhone = s.refs.entry === 'phone'
        const chat = isPhone ? chatMap.get(id.toLowerCase()) : undefined
        const contactId = isPhone ? (chat !== undefined ? chat.contactId : s.refs.contactId ?? ownerIdOf(id)) : s.refs.contactId
        let title = s.title
        if (isPhone && (title === '' || title === undefined)) {
          const seq = id.slice(-2)
          title = contactName(contactId) + ' · 第' + seq + '话'
        }
        writeJson(join(outDir, 'stories', id + '.json'), {
          id: s.id,
          title,
          summary: s.summary,
          category: categoryOf(id),
          entry: s.refs.entry,
          locale: 'zh-CN',
          commands: s.commands,
          meta: {
            episodeId: s.episodeId,
            speakerIds: s.speakerIds,
            contactId,
            sceneHeadings: s.sceneHeadings,
          },
        })
        refs.push({
          id: s.id,
          title: title || s.id,
          summary: s.summary,
          file: 'stories/' + id + '.json',
          category: categoryOf(id),
          entry: s.refs.entry,
          ownerId: ownerIdOf(id),
          contactId,
          orderLabel: isPhone ? id.slice(-2) : undefined,
          episodeId: s.episodeId,
          hasBranch: s.hasBranch,
          commandCount: s.commands.length,
        })
        storiesForSearch.push({ ref: refs[refs.length - 1], commands: s.commands })
        // 剧本内首个场景头时间（线路图列时间兜底源：无 ts 表数据的关卡）
        const head = s.sceneHeadings[0]
        if (head !== undefined && typeof head.time === 'string' && head.time !== '') {
          sceneHeads.set(id.toLowerCase(), head.month + head.date + ' ' + head.time)
        }
      } catch (err) {
        diagnostics.push({ level: 'error', code: 'PARSE_FAILED', message: id + ': ' + String(err) })
      }
    }
  }

  const speakers = buildSpeakers(args.preset)
  if (speakers !== null) writeJson(join(outDir, 'speakers.json'), speakers)

  // AvgCharacter 原始记录（全字段）：映射页要展示复用关系与名牌色
  const avgCharacter = buildAvgCharacter(args.preset)
  if (avgCharacter !== null) writeJson(join(outDir, 'avg-character.json'), { records: avgCharacter })

  if (contacts !== null) writeJson(join(outDir, 'contacts.json'), { contacts })

  // ==SEXn== 性别代词表（他/她、哥哥/姐姐……，来自 AvgUIText.SEX）
  const sexWords = buildSexWords(args.preset)
  if (sexWords !== null) writeJson(join(outDir, 'sex-words.json'), sexWords)

  // 随包预置检索索引（capabilities.search）：运行时免解析直读
  const searchDocs = []
  if (speakers !== null && storiesForSearch.length > 0) {
    // 主角行落哨兵而不是当前取名，索引才能跨改名复用（展示时再替换）
    const names = indexSpeakerNames(speakers)
    for (const it of storiesForSearch) {
      try {
        searchDocs.push(...extractDocs(it.ref, it.commands, names))
      } catch (err) {
        diagnostics.push({ level: 'warn', code: 'SEARCH_EXTRACT_FAILED', message: it.ref.id + ': ' + String(err) })
      }
    }
  }
  if (searchDocs.length > 0) {
    mkdirSync(join(outDir, 'search'), { recursive: true })
    // 列式行存储：字段名只在表头落一次，lower 不落盘，解码见 shared/beats 的 decodeSearchPreset
    writeFileSync(join(outDir, 'search', 'search-index.json'), JSON.stringify(encodeSearchDocs(searchDocs)) + '\n', 'utf8')
  }

  if (args.lang !== undefined) {
    mkdirSync(join(outDir, 'text', 'zh-CN'), { recursive: true })
    // 文件名统一小写：ss-data 是 PascalCase，数据包契约按小写取
    for (const f of readdirSync(args.lang)) {
      if (!f.toLowerCase().endsWith('.json')) continue
      // 重新序列化为紧凑格式，两个取数源的缩进差异不会改变包内字节
      const table = JSON.parse(readFileSync(join(args.lang, f), 'utf8'))
      writeFileSync(join(outDir, 'text', 'zh-CN', f.toLowerCase()), JSON.stringify(table) + '\n', 'utf8')
    }
  }

  writeJson(join(outDir, 'catalog', 'collections.json'), { collections: buildCollections(refs) })
  writeJson(join(outDir, 'stories', 'index.json'), { stories: refs })

  // 活动期次对照表（期次 ↔ 活动主题 id ↔ 素材）：从游戏的 ActivityStory / ActivityStoryChapter 两张表读出，
  // 前端据此给活动期次配卡面图，不再在前端写死对照表。
  const activityThemes = args.data !== undefined ? buildActivityThemes(args.data) : null
  if (activityThemes !== null) writeJson(join(outDir, 'catalog', 'activity-themes.json'), { themes: activityThemes })

  // 主线线路图（官方 UI 预制体布局 goChapter_N + Story 表 ParentStoryId 链）
  const topo = buildMainlineTopo(args.lang, args.data, refs, sceneHeads, args.layout)
  if (topo !== null) writeJson(join(outDir, 'catalog', 'mainline-topo.json'), topo)

  writeJson(join(outDir, 'manifest.json'), {
    schemaVersion: 3,
    packageId: 'stellasora-sample',
    name: '星塔旅人 剧情数据包',
    version: new Date().toISOString().slice(0, 10).split('-').join('.'),
    generatedAt: new Date().toISOString(),
    defaultLocale: 'zh-CN',
    locales: ['zh-CN'],
    capabilities: {
      stories: refs.length > 0,
      phone: refs.some((r) => r.entry === 'phone'),
      speakers: speakers !== null,
      avgCharacter: avgCharacter !== null,
      contacts: contacts !== null,
      sexWords: sexWords !== null,
      commandSchema: false,
      assets: false,
      search: searchDocs.length > 0,
      branches: false,
    },
    paths: {
      collections: 'catalog/collections.json',
      storyIndex: 'stories/index.json',
      storiesDir: 'stories/',
      speakers: speakers !== null ? 'speakers.json' : undefined,
      avgCharacter: avgCharacter !== null ? 'avg-character.json' : undefined,
      contacts: contacts !== null ? 'contacts.json' : undefined,
      sexWords: sexWords !== null ? 'sex-words.json' : undefined,
      textDir: args.lang !== undefined ? 'text' : undefined,
      searchIndex: searchDocs.length > 0 ? 'search/search-index.json' : undefined,
      activityThemes: activityThemes !== null ? 'catalog/activity-themes.json' : undefined,
    },
    attribution: {
      sourceName: '游戏解包数据（用户自备）',
      notice: '本数据包由用户自行生成，版权归游戏原权利方所有；仅供学习研究。',
    },
  })

  if (variantDeduped > 0) {
    diagnostics.push({
      level: 'info',
      code: 'TEXT_VARIANT_DEDUPED',
      message: `${variantDeduped} 个台词变体槽位与中文女版同文，已清空（空串即回退，取词结果不变）`,
    })
  }
  writeJson(join(outDir, 'diagnostics.json'), { items: diagnostics })

  console.log('剧本：' + refs.length + ' 篇')
  const count = (e) => refs.filter((r) => r.entry === e).length
  console.log('  phone=' + count('phone') + ' mixed=' + count('mixed') + ' bubble=' + count('bubble') + ' avg=' + count('avg'))
  console.log('分支篇目：' + refs.filter((r) => r.hasBranch).length)
  console.log('说话人：' + (speakers !== null ? Object.keys(speakers.names).length : 0))
  console.log('AvgCharacter 记录：' + (avgCharacter !== null ? avgCharacter.length : 0))
  console.log('联系人：' + (contacts ? contacts.length : 0))
  console.log('诊断：' + diagnostics.length + ' 条')
  console.log('输出：' + outDir)
}

main()
