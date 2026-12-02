/**
 * 语义 passes：命令流 → Beat[]（全分支静态视图）—— 对齐 reference/upstream-archive passes.extract_beats。
 * 供「全文模式」阅读、检索与后续分支拓扑使用；播放模式走 core/player 解释器。
 */
import { bareText } from './markup'
import { DEFAULT_TEXT_PREFS, plainText, resolveVariantText, textVariantSlots, type TextPrefs } from './text-rules'
import { eraMarkerIn, timeMarkerIn } from './time-markers'
import type { SearchDoc, StoryCommand } from '../data/types'
import { computeSkipSet } from './fold-animations'
import { FORK_DEFS, forkOptions, type ChoiceOption, type ForkKind } from './forks'

export type Beat =
  | { k: 'talk'; speaker: string; speakerId: string; text: string; thought: boolean; sticker?: string; channel: 'talk' | 'msg' | 'bubble'; /** 同句的其他版本（男女主 / 中配日配字幕），检索用 */ variants?: string[] }
  | { k: 'bubble'; speaker: string; speakerId: string; text: string; variants?: string[] }
  | { k: 'choice'; kind: ForkKind; groupId: string; idx: number; prompt: string; options: ChoiceOption[] }
  | { k: 'branch_open'; option: string; /** 所属选项组 id 与选项序号（1 基）——全文模式点击选项跳转定位用 */ group: string; pick: number; /** 该组 Begin 命令下标：同篇内 group id 会重复，跳转必须靠它区分（见 interpreter.ts 头注释） */ beginIdx: number }
  | { k: 'merge'; count: number; forks: number; silent: string[]; /** 参与本次合流的选项组 id（嵌套时内层在前）——分支/合流双向跳转用 */ groups: string[]; /** 与 groups 一一对应的 Begin 命令下标 */ beginIdxs: number[] }
  | { k: 'wave'; no: string }
  | { k: 'scene'; time: string; date: string; place: string }

export interface StoryMetaText {
  recap: string
  episode: string
  title: string
}

export interface ExtractResult {
  meta: StoryMetaText
  beats: Beat[]
}

export interface ExtractContext {
  /** 说话人 id → 显示名 */
  speakers: Record<string, string>
  /** 台词变体偏好（不传按游戏默认：中文文本 + 日语配音 + 女主） */
  textPrefs?: TextPrefs
}

interface Frame {
  group: string
  /** 该组 Begin 命令下标 —— 同篇内 group id 会重复，分支/合流/跳转全靠它区分作用域 */
  beginIdx: number
  titles: string[]
  cur: number | null
  opened: Set<number>
}

const CLOSE_SUFFIX: Array<[string, string]> = [
  ['ChoiceJumpTo', 'jump'],
  ['ChoiceRollover', 'roll'],
  ['ChoiceEnd', 'end'],
]

function isResourceName(s: string): boolean {
  if (s.length < 3) return false
  return /^[A-Za-z][A-Za-z0-9_]*(\/[A-Za-z0-9_]+)*$/.test(s)
}

/** 取该命令在当前偏好下的「原始标记文本」（渲染时再由 markup 解析）。 */
function compile(c: StoryCommand, prefs: TextPrefs): string {
  return resolveVariantText(c.param, c.cmd, prefs)
}

/**
 * 同一句台词的全部不同版本（去重后的原始标记文本）。
 * 检索要跨性别与配音语言，所以整句的四个槽位都收；展示时只挑命中那一版。
 */
function variantTexts(c: StoryCommand): string[] {
  const out: string[] = []
  for (const i of textVariantSlots(c.cmd)) {
    const v = c.param[i]
    if (typeof v === 'string' && v !== '' && !out.includes(v)) out.push(v)
  }
  return out
}

function nameOf(ctx: ExtractContext, id: unknown): string {
  const key = typeof id === 'string' ? id : ''
  return ctx.speakers[key] ?? key
}

export function extractBeats(commands: StoryCommand[], ctx: ExtractContext): ExtractResult {
  const beats: Beat[] = []
  const skip = computeSkipSet(commands)
  const prefs = ctx.textPrefs ?? DEFAULT_TEXT_PREFS
  const stack: Frame[] = []
  const pendingClose: Array<{ group: string; beginIdx: number; titles: string[]; opened: Set<number> }> = []
  let lastMarker: string | null = null
  const meta: StoryMetaText = { recap: '', episode: '', title: '' }

  const frameFor = (group: string): Frame | undefined =>
    [...stack].reverse().find((f) => f.group === group)
  const active = (): [Frame, number] | undefined => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const f = stack[i]
      if (f.cur !== null) return [f, f.cur]
    }
    return undefined
  }

  for (let ci = 0; ci < commands.length; ci++) {
    const c = commands[ci]
    const head = typeof c.param[0] === 'string' ? c.param[0] : ''
    const kind = FORK_DEFS[c.cmd]
    if (kind) {
      const r = forkOptions(kind, c.param, prefs)
      const options = r.options.filter((o) => o.title !== '')
      if (options.length > 0) {
        beats.push({ k: 'choice', kind, groupId: head, idx: ci, prompt: r.prompt, options })
        lastMarker = null
        // phone（SetPhoneMsgChoice*）与其余三种方言**结构完全一致**：
        // Begin → 若干 JumpTo 分支 → End，实测 340 个 phone 选项组全部闭合。
        // 早先这里写成 `if (kind !== 'phone')` 不压栈，导致 pm 篇的选项在阅读器里
        // 既不可点击、也没有「分支 ▸ / 合流」提示（用户报的「pm 的选项没有分支提示」）。
        stack.push({ group: head, beginIdx: ci, titles: options.map((o) => o.title), cur: null, opened: new Set() })
      }
      continue
    }
    const closer = CLOSE_SUFFIX.find(([suffix]) => c.cmd.endsWith(suffix))
    if (closer) {
      const act = closer[1]
      const fr = frameFor(head)
      if (fr) {
        if (act === 'jump') {
          const v = c.param[1]
          fr.cur = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10)
          if (Number.isNaN(fr.cur)) fr.cur = null
        } else if (act === 'roll') {
          fr.cur = null
        } else {
          stack.splice(stack.indexOf(fr), 1)
          if (fr.opened.size > 0) pendingClose.push({ group: fr.group, beginIdx: fr.beginIdx, titles: fr.titles, opened: fr.opened })
          lastMarker = null
          if (stack.length === 0 && pendingClose.length > 0) {
            const total = pendingClose.reduce((s, p) => s + p.opened.size, 0)
            const silent: string[] = []
            for (const p of pendingClose) {
              p.titles.forEach((t, i) => {
                if (!p.opened.has(i + 1) && !silent.includes(t)) silent.push(t)
              })
            }
            beats.push({
              k: 'merge',
              count: total,
              forks: pendingClose.length,
              silent,
              groups: pendingClose.map((p) => p.group),
              beginIdxs: pendingClose.map((p) => p.beginIdx),
            })
            pendingClose.length = 0
          }
        }
      }
      continue
    }
    if (c.cmd === 'SetTalk' || c.cmd === 'SetPhoneMsg') {
      if (c.param.length < 3) continue
      if (skip.has(ci)) continue
      const text = compile(c, prefs)
      if (bareText(text) === '') continue
      const talkType = String(c.param[0])
      const spk = c.param[1]
      // SetPhoneMsg 的资源名文本 = 表情/图片贴纸（emoji_xxx / pic_xxx）
      const bare = bareText(text)
      const sticker = c.cmd === 'SetPhoneMsg' && isResourceName(bare) ? bare : undefined
      if (c.cmd === 'SetTalk' && isResourceName(bareText(text))) continue
      const fr = active()
      if (fr) {
        const [f, kk] = fr
        const marker = f.group + ':' + String(kk)
        if (marker !== lastMarker) {
          const title = kk - 1 < f.titles.length ? f.titles[kk - 1] : '分支' + String(kk)
          beats.push({ k: 'branch_open', option: title, group: f.group, beginIdx: f.beginIdx, pick: kk })
          lastMarker = marker
        }
        f.opened.add(kk)
      }
      const altTexts = variantTexts(c).filter((v) => v !== text)
      beats.push({
        k: 'talk',
        speaker: nameOf(ctx, spk),
        speakerId: typeof spk === 'string' ? spk : '',
        text,
        thought: talkType === '2' && c.cmd === 'SetTalk',
        sticker,
        channel: c.cmd === 'SetPhoneMsg' ? 'msg' : 'talk',
        variants: altTexts.length > 0 ? altTexts : undefined,
      })
      continue
    }
    if (c.cmd === 'SetBubble') {
      if (c.param.length < 3) continue
      const text = compile(c, prefs)
      if (bareText(text) === '' || isResourceName(bareText(text))) continue
      const altTexts = variantTexts(c).filter((v) => v !== text)
      beats.push({
        k: 'bubble',
        speaker: nameOf(ctx, c.param[0]),
        speakerId: typeof c.param[0] === 'string' ? c.param[0] : '',
        text,
        variants: altTexts.length > 0 ? altTexts : undefined,
      })
      continue
    }
    if (c.cmd === 'SetGroupId') {
      beats.push({ k: 'wave', no: head })
      continue
    }
    if (c.cmd === 'SetSceneHeading') {
      const s = [...c.param, '', '', '', '', ''].slice(0, 5).map((v) => (typeof v === 'string' ? plainText(v) : ''))
      beats.push({
        k: 'scene',
        time: s[0],
        date: [s[1], s[2]].filter(Boolean).join(' '),
        place: [s[3], s[4]].filter(Boolean).join(' '),
      })
      continue
    }
    if (c.cmd === 'SetIntro') {
      const s = c.param.map((v) => (typeof v === 'string' ? v : ''))
      if (s.length >= 4) {
        meta.recap = plainText(s[3])
        meta.episode = plainText(s[1])
        meta.title = plainText(s[2])
      }
    }
  }
  return { meta, beats }
}

/** 只有问号占位的场景时间（??月 ??日 ??:??）。 */
const PLACEHOLDER_ONLY = /^[?\s:月日]+$/

/**
 * 场景标题 → 结果行显示的时间。
 * 有真实日期/时钟就用「日期 时钟」；整条都是「??」占位时单看日期时钟毫无信息量，
 * 所以原样保留完整场景标题（含地点），不因为是占位就回退成未知。
 */
function sceneTimeMarker(b: { time: string; date: string; place: string }): string {
  const date = b.date.replace(/\s+/g, ' ').trim()
  const time = b.time.replace(/\s+/g, ' ').trim()
  const stamp = [date, time].filter((s) => s !== '').join(' ')
  if (stamp !== '' && PLACEHOLDER_ONLY.test(stamp)) {
    return [time, date, b.place.replace(/\s+/g, ' ').trim()].filter((s) => s !== '').join(' · ')
  }
  return stamp
}

/** 检索用变体：去掉空串与与当前版本同文者（同文变体在包里已被清空，正常情况下不会有重复）。 */
function otherVariants(variants: string[] | undefined, text: string): string[] | undefined {
  if (variants === undefined) return undefined
  const out: string[] = []
  for (const v of variants) {
    const t = v.replace(/\s+/g, ' ').trim()
    if (t !== '' && t !== text && !out.includes(t)) out.push(t)
  }
  return out.length > 0 ? out : undefined
}

/** 单篇提取可检索句（SearchDoc）—— 纯函数，主线程 / Web Worker / 数据包构建脚本共用。 */
export function extractDocs(
  ref: { id: string; title: string; category: string; entry: SearchDoc['entry'] },
  commands: StoryCommand[],
  speakerNames: Record<string, string>,
  textPrefs?: TextPrefs,
): SearchDoc[] {
  const out: SearchDoc[] = []
  // 当前所处的时间（向上推到最近的时间标记），空串 = 这一段之前还没有任何时间信息
  let time = ''
  // 当前所处的年份：旁白一提到就整篇沿用，不会被后续的日期/时钟 标记冲掉
  let era = ''
  const push = (
    kind: SearchDoc['kind'],
    speaker: string,
    text: string,
    beatIdx: number,
    variants?: string[],
  ): void => {
    const t = text.replace(/\s+/g, ' ').trim()
    if (t === '') return
    out.push({
      storyId: ref.id,
      storyTitle: ref.title,
      category: ref.category,
      entry: ref.entry,
      kind,
      beatIdx,
      speaker,
      time,
      era,
      text: t,
      lower: t.toLowerCase(),
      variants: otherVariants(variants, t),
    })
  }
  try {
    const { beats } = extractBeats(commands, { speakers: speakerNames, textPrefs })
    for (let i = 0; i < beats.length; i++) {
      const b = beats[i]
      // 时间只在场景标题和旁白处刷新，其余条目沿用最近一次的标记（choices 等自然继承）
      if (b.k === 'scene') {
        time = sceneTimeMarker(b) || time
      } else if (b.k === 'talk' && b.speaker === '' && !b.sticker) {
        era = eraMarkerIn(b.text) || era
        time = timeMarkerIn(b.text) || time
      }
      if (b.k === 'talk') {
        if (b.sticker) continue
        push('talk', b.speaker, b.text, i, b.variants)
      } else if (b.k === 'bubble') {
        push('bubble', b.speaker, b.text, i, b.variants)
      } else if (b.k === 'choice') {
        for (const o of b.options) push('choice', '', o.title, i, o.variants)
      } else if (b.k === 'scene') {
        // 场景标题（SetSceneHeading）：时间 · 日期 · 地点。搜索页里按「场景」展示，
        // 用来找「某个地点/时段发生在哪一篇」，这是原先只收台词/选项时搜不到的维度。
        push('scene', '', [b.time, b.date, b.place].filter(Boolean).join(' · '), i)
      }
    }
  } catch {
    // 单篇失败不影响整体索引
  }
  return out
}

// ---------- 随包预置索引的列式序列化 ----------
// JSON 按对象存 doc 时，~10^5 句重复 11 个字段名的结构开销占文件一半以上，行数组让字段名只在表头落一次；
// lower 与 text 逐字节重复（见上方 push 里的赋值），不落盘，解码时现算。

export const SEARCH_DOC_FIELDS = [
  'storyId',
  'storyTitle',
  'category',
  'entry',
  'kind',
  'beatIdx',
  'speaker',
  'time',
  'era',
  'text',
  'variants',
] as const

export interface SearchDocsPreset {
  format: 'columnar-1'
  fields: readonly string[]
  docs: unknown[][]
}

// variants 为 undefined 时落 null，行内位置不能缺省
export function encodeSearchDocs(docs: readonly SearchDoc[]): SearchDocsPreset {
  return {
    format: 'columnar-1',
    fields: SEARCH_DOC_FIELDS,
    docs: docs.map((d) => [
      d.storyId,
      d.storyTitle,
      d.category,
      d.entry,
      d.kind,
      d.beatIdx,
      d.speaker,
      d.time,
      d.era,
      d.text,
      d.variants ?? null,
    ]),
  }
}

// 只认 columnar-1 与旧版 { docs } 对象数组两种形态；不支持时返回 null，调用方降级到运行时建索引
export function decodeSearchPreset(json: unknown): SearchDoc[] | null {
  const preset = json as { format?: unknown; fields?: unknown; docs?: unknown }
  if (preset.format === 'columnar-1') {
    if (JSON.stringify(preset.fields) !== JSON.stringify(SEARCH_DOC_FIELDS)) return null
    if (!Array.isArray(preset.docs)) return null
    return preset.docs.map((row) => {
      const text = row[9] as string
      return {
        storyId: row[0] as string,
        storyTitle: row[1] as string,
        category: row[2] as string,
        entry: row[3] as SearchDoc['entry'],
        kind: row[4] as SearchDoc['kind'],
        beatIdx: row[5] as number,
        speaker: row[6] as string,
        time: row[7] as string,
        era: row[8] as string,
        text,
        lower: text.toLowerCase(),
        variants: row[10] === null ? undefined : (row[10] as string[]),
      }
    })
  }
  return Array.isArray(preset.docs) && preset.docs.length > 0 ? (preset.docs as SearchDoc[]) : null
}
