// src/core/data/types.ts
/**
 * 领域类型 —— 与 docs/data-model.md §4 对齐（数据包契约）。
 * 软件不内置任何游戏内容；一切文本/目录/角色名/联系人来自数据包。
 */

export type Locale = 'zh-CN' | (string & {})

/* ------------------------------------------------------------------ */
/* manifest                                                            */
/* ------------------------------------------------------------------ */

export interface DataPackageManifest {
  schemaVersion: 3
  packageId: string
  name: string
  version: string
  gameVersion?: string
  generatedAt?: string
  defaultLocale: Locale
  locales: Locale[]
  capabilities: PackageCapabilities
  paths: DataPackagePaths
  attribution?: {
    sourceName?: string
    sourceUrl?: string
    license?: string
    notice?: string
  }
}

export interface PackageCapabilities {
  stories: boolean
  /** 是否含 pm 短信剧情（心链可用） */
  phone: boolean
  /** 说话人名字表（无则台词只能显示原始 id） */
  speakers: boolean
  // AvgCharacter 原始角色表（含复用关系 / 名牌色，映射页用）
  avgCharacter?: boolean
  /** 手机联系人/群聊文本 */
  contacts: boolean
  /** ==SEXn== 性别代词表（他/她、哥哥/姐姐……，来自 AvgUIText.SEX） */
  sexWords: boolean
  /** 指令 schema 字典（schema 非数据，推荐随包） */
  commandSchema: boolean
  /** 可选资源映射 */
  assets: boolean
  /** 预置检索索引 */
  search: boolean
  /** 是否带预计算分支图 */
  branches: boolean
}

export interface DataPackagePaths {
  collections: string
  storyIndex: string
  storiesDir: string
  commandSchema?: string
  optionSets?: string
  speakers?: string
  avgCharacter?: string
  contacts?: string
  sexWords?: string
  textDir?: string
  assetMap?: string
  searchIndex?: string
}

/* ------------------------------------------------------------------ */
/* 目录树                                                              */
/* ------------------------------------------------------------------ */

/** 与 stellasora-archive 的 9 大类一一对应（`cg` / `event` 是 story-data 实际输出的写法） */
export type CollectionKind =
  | 'mainline'
  | 'character'
  | 'activity'
  | 'event'
  | 'cg'
  | 'secret'
  | 'sidestory'
  | 'npc-bond'
  | 'prologue'
  | 'battle-bubble'
  | 'commission'

export interface Collection {
  id: string
  kind: CollectionKind
  title: string
  description?: string
  order: number
  grouping: GroupingKind
  groups: ContentGroup[]
  storyCount: number
}

export type GroupingKind =
  | 'chapter'
  | 'affinity'
  | 'activity-period'
  | 'settlement-type'
  | 'storyset'
  | 'flat'

export interface ContentGroup {
  id: string
  title: string
  subtitle?: string
  era?: string
  order: number
  /** 活动三级分组（期 → 阶段） */
  stages?: ContentGroup[]
  stories: StoryRef[]
}

/** 篇目引用（轻量；正文按需加载） */
export interface StoryRef {
  id: string
  title: string
  summary?: string
  orderLabel?: string
  file: string
  category: StoryCategory
  entry: StoryEntryKind
  /** 归属编号（如角色剧情 103），仅用于分组，非角色实体 */
  ownerId?: string
  /** entry=phone 时关联手机联系人 */
  contactId?: string
  chapterId?: string
  episodeId?: string
  jumpTargets?: string[]
  hasBranch?: boolean
  commandCount?: number
  tags?: string[]
}

export type StoryCategory =
  | 'mainline'
  | 'special'
  | 'character'
  | 'cg'
  | 'bubble'
  | 'event'
  | 'dating'
  | 'secret'
  | 'sidestory'
  | 'npc-bond'
  | 'prologue'
  | 'battle-bubble'
  | 'commission'

/** 呈现形态：决定用哪个视图播放 */
export type StoryEntryKind = 'avg' | 'phone' | 'bubble' | 'battle' | 'caption' | 'mixed'

/* ------------------------------------------------------------------ */
/* 剧本命令流（无损）                                                   */
/* ------------------------------------------------------------------ */

export type StoryParam = string | number | boolean | null

/** 与原始 Lua 一一对应；允许尾部多余槽位 */
export interface StoryCommand {
  cmd: string
  param: StoryParam[]
}

/** stories/{id}.json（JSON 输入源；Lua 输入源由解析器直接产生 Command IR） */
export interface Story {
  id: string
  title: string
  summary: string
  category: StoryCategory
  entry: StoryEntryKind
  locale: Locale
  commands: StoryCommand[]
  meta?: StoryIndexMeta
}

/** 生成期索引信息（供列表/检索，非必要） */
export interface StoryIndexMeta {
  episodeId?: string
  speakerIds?: string[]
  contactId?: string
  sceneHeadings?: SceneHeading[]
  jumpTargets?: string[]
  choiceGroups?: string[]
}

export interface SceneHeading {
  time: string
  month: string
  date: string
  place: string
  subPlace?: string
}

/* ------------------------------------------------------------------ */
/* 说话人 / 联系人（纯文本，最小化）                                     */
/* ------------------------------------------------------------------ */

export interface SpeakersDoc {
  /** 说话人 id → 显示名，含主角（"avg1_103": "琥珀"） */
  names: Record<string, string>
  /** 旁白 id（游戏里名字为空、不画名牌）；缺省视为没有 */
  narrationIds?: string[]
  /** 主角名可被玩家改写；正文占位符在渲染时替换 */
  player?: {
    /** 主角立绘 id（avg3_100 女 / avg3_101 男），显示玩家昵称 */
    speakerIds: string[]
    /** 剧本里的玩家占位 id（"1"），同样显示玩家昵称 */
    talkIds?: string[]
    defaultName: string
    placeholders: string[]
  }
}

export interface ContactsDoc {
  contacts: Contact[]
}

// AvgCharacter 原始记录（`AvgCharacter.lua` 的一条）。
// 与 `SpeakersDoc.names` 的区别：speakers 是运行时最小契约（id → 显示名），这里保留全部字段——复用关系（`reuse`）、名牌底色（`nameBgColor`）、资源版本（`ver`）。
export interface AvgCharacterRecord {
  // 角色 id（`avg1_103` / `avg3_100` / `0`）
  id: string
  // 显示名；空串 = 运行时不画名牌（旁白 / 玩家）
  name?: string
  // 后缀（仅旁白 / 玩家 / 主角立绘几条用到）
  surfix?: string
  // 名牌底色（`#RRGGBB`）
  nameBgColor?: string
  // 复用目标 id：该条沿用另一条的角色设定
  reuse?: string
  // 资源版本号
  ver?: string
}

export interface AvgCharacterDoc {
  records: AvgCharacterRecord[]
}

/** ==SEXn== 性别代词表（sex-words.json）：n → 女主词 / 男主词。 */
export interface SexWordsDoc {
  words: Record<string, { female: string; male: string }>
}

export interface Contact {
  id: string
  kind: 'character' | 'group'
  name: string
  signature?: string
  landmark?: string
  /** 会话内出现的说话人（用于把篇目归到该会话） */
  speakerIds?: string[]
}

/* ------------------------------------------------------------------ */
/* 诊断                                                                */
/* ------------------------------------------------------------------ */

export interface Diagnostic {
  level: 'info' | 'warn' | 'error'
  code: string
  message: string
  storyId?: string
  cmd?: string
  commandIndex?: number
}

/* ------------------------------------------------------------------ */
/* 检索（句级文档，随包预置索引与运行时建索引共用）                        */
/* ------------------------------------------------------------------ */

/**
 * 检索条目的种类。
 *
 * `scene` 是 `SetSceneHeading` 的场景标题（时间 · 日期 · 地点），不是台词，展示时按「场景」标注。
 */
export type SearchDocKind = 'talk' | 'bubble' | 'choice' | 'scene'

/** 一条可检索的句子（台词 / 气泡 / 选项文案 / 场景标题）。 */
export interface SearchDoc {
  storyId: string
  storyTitle: string
  category: string
  entry: StoryEntryKind
  /** 条目种类（旧索引缺此字段 → 视为过期，见 search-index.presetIsCurrent） */
  kind: SearchDocKind
  /** beat 下标，用于跳转 /reader?at= 定位 */
  beatIdx: number
  /** 说话人显示名（选项与场景为空串） */
  speaker: string
  /**
   * 向上推到的时间标记（场景标题的日期/时钟，或旁白里的日期短语）。
   * 空串 = 本篇这一段之前没有任何时间信息，展示时回退到关卡时间。
   */
  time: string
  /**
   * 向上推到的年代标记（「星塔历996年」这类年份，或「遥远的过去」这类年代词）：
   * 一旦出现就整篇生效，比日期/时钟活得久。
   * 空串 = 本篇没提过年份/年代，展示时回退到线路图章节的时代。
   */
  era: string
  text: string
  /** 小写副本，避免每次查询重复 toLowerCase */
  lower: string
  /**
   * 同一句台词的其他版本（原样标记文本，已折叠空白）：男女主台词、中配/日配字幕各不相同。
   * 检索不分性别与配音语言，命中哪一版就展示哪一版（见 results.matchedText）。
   */
  variants?: string[]
}

/* ------------------------------------------------------------------ */
/* 数据源统一接口                                                       */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 主线线路图                                                            */
/* ------------------------------------------------------------------ */

/** 线路图节点（网格布局：depth=列、lane=行，坐标由数据包落盘）。 */
export interface MainlineNode {
  /** Story 表脚本名（STm01_01） */
  script: string
  /** 对应 AVG 脚本 id 小写（有且存在于数据包时可点击阅读） */
  storyId?: string
  /** 编号（01 / 08A / 终局 / BT03 / 幕间 上） */
  code: string
  title: string
  /** 关卡介绍（story 表 .2 一句话简介），tooltip 用 */
  desc?: string
  /** 关卡预览横幅名（该章 storychapter.bytes f9 → banner_avg_chapterX，tooltip 预览图用） */
  banner?: string
  /** story=剧情 battle=战斗 memory=追忆（唱片圆卡） */
  kind: 'story' | 'battle' | 'memory'
  /** 时间胶囊（StoryChapterTimeStamp） */
  time?: string
  /** 列（时间线横向） */
  depth: number
  /** 行（分叉车道，0=主线） */
  lane: number
  /** BE/终局（IsBranch）：叠在本卡正下方的小卡，与本卡同框，不占车道、不汇合 */
  be?: MainlineNode[]
}

export interface MainlineEdge {
  from: string
  to: string
}

export interface MainlineChapter {
  chapter: number
  label: string
  name: string
  era: string
  /** 章节竖版图名（storychapter.bytes f8 → chapter_stage_XX，选章海报卡从 api.ennead.cc 加载 .png） */
  image?: string
  nodes: MainlineNode[]
  edges: MainlineEdge[]
  /**
   * 列时间胶囊（排序轴）：colTimes[depth] = 该列顶部显示的时间文本列表。
   * 由 f3 映射组时间落盘——与 node.time（节点自身实际时间，tooltip 用）是两个概念。
   */
  colTimes?: string[][]
}

export interface MainlineTopo {
  chapters: MainlineChapter[]
}

/**
 * 活动期次对照表（`catalog/activity-themes.json`）：期次 ↔ 游戏内活动主题 ↔ 素材。
 *
 * 来源是游戏的两张表（`ActivityStory` / `ActivityStoryChapter`），前端不写死对照关系：
 * 期次号与活动主题 id 没有推导关系（第 1 期是 11100、第 2 期 20101、第 3 期又回到 10104），
 * 只能由数据包带过来。
 */
export interface ActivityTheme {
  /** 期次号（1–13，与篇目 id `STev_XX_YY` 的 `XX` 一致） */
  period: number
  /** 游戏内活动主题 id（`11100`） */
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
  stories?: Record<string, string>
}

export interface ActivityThemeDoc {
  themes: ActivityTheme[]
}

// 线路图一章的旁证（`mainline-topo.json` 一章一份，界面按篇目 id 反查）。
// 档案库的主线卡要「章名 + 副题 + 章节竖版海报」，这三样都在线路图的一章里，横幅取该章第一个节点的。
export interface MainlineChapterRef {
  // 章号（线路图里的编号，1 起；插在中间的特别篇也占一号）
  chapter: number
  // 章名（第一章 / 特别篇）
  label: string
  // 副题（没有记忆的生物）
  name: string
  // 年份（时代纪年，如「星塔历 996 年」；卡头「N 篇」前面显示的就是它）
  era?: string
  // 章节竖版图名（chapter_stage_01），卡片侧边海报用
  image?: string
  // 该章关卡预览横幅名（banner_avg_chapter1），hover 浮层兜底图
  banner?: string
}
