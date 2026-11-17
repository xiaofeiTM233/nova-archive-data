/**
 * 魔术字 / 占位符 / Unity 富文本解析 —— 覆盖数据中实测出现的全部标记：
 * - ==RT== 换行  ==W== 打字停顿  ==PLAYER_NAME== 主角名占位
 * - ==SEXn== 性别代词占位（他/她、哥哥/姐姐……，词表来自数据包 AvgUIText.SEX；
 *   按设置页「主角性别」取词，缺失编号回退「TA」）
 * - _NOT_IN_LOG_ 非入日志帧前缀（裸标记、无 ==，动画帧折叠用）——解析前先剥掉
 * - 可忽略标记：==A<n>== 一族（==A1== ==A2== ==A4== ==A0.5== ==A0.03==，演出/透明度参数）
 *   以及负数形态（==A-1== ==A-2== ==A-0.5==，全屏字幕自动播放/停留时长标记）
 *   以及 ==B== ==P== ==Off== ==NOT_IN_LOG==
 * - <r=注音>本体</r> Ruby 注音（魔术字，位置型：注音从标记位置居中上浮，
 *   不包裹/抓取周围文字；本体可为空，此时注音悬于标记点正上方）；
 *   <size=N>；<color=x>；<align=x>；
 *   <alpha=#x> <margin=x> <margin-left=x> <margin-right=x> <b> <i> 为透明包裹（只留内容）；<br> 换行
 */
import { NONLOG_PREFIX } from './text-rules'

export type RtkNode =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'ruby'; note: string; children: RtkNode[] }
  | { t: 'size'; v: number; children: RtkNode[] }
  | { t: 'color'; v: string; children: RtkNode[] }
  | { t: 'align'; v: string; children: RtkNode[] }
  | { t: 'ph'; key: string }
  | { t: 'sex'; n: number }

const IGNORABLE = new Set(['B', 'P', 'Off', 'NOT_IN_LOG'])
/** ==A<n>== 一族（A1 / A2 / A4 / A0.5 / A0.03 / A-1 / A-2…）都是演出参数标记，一律忽略 */
const IGNORABLE_A = /^A-?\d/

export interface MarkupPlaceholders {
  PLAYER_NAME?: string
  [key: string]: string | undefined
}

const TAG = /<(\/?)(r|size|color|align|alpha|margin-left|margin-right|margin|b|i)(?:=([^>]*))??>/g
const MARK = /==([A-Za-z_][A-Za-z0-9_.-]*)==/g
const WRAP = new Set(['alpha', 'margin', 'margin-left', 'margin-right', 'b', 'i'])

interface Frame {
  kind: 'ruby' | 'size' | 'color' | 'align' | 'wrap'
  note?: string
  v?: string | number
  children: RtkNode[]
}

function splitNext(raw: string, from: number): { at: number; len: number; kind: 'tag' | 'mark'; m: RegExpExecArray } | null {
  TAG.lastIndex = from
  const t = TAG.exec(raw)
  MARK.lastIndex = from
  const k = MARK.exec(raw)
  if (t !== null && (k === null || t.index <= k.index)) {
    return { at: t.index, len: t[0].length, kind: 'tag', m: t }
  }
  if (k !== null) return { at: k.index, len: k[0].length, kind: 'mark', m: k }
  return null
}

/** 解析为富文本节点树。未知标记按字面保留；占位符可由 placeholders 替换。 */
export function parseMarkup(src: string): RtkNode[] {
  // 非入日志帧前缀是裸标记（无 ==），解析前先剥掉，避免原样显示
  const raw = src.replaceAll(NONLOG_PREFIX, '')
  const root: RtkNode[] = []
  const stack: Frame[] = []
  const top = (): RtkNode[] => (stack.length > 0 ? stack[stack.length - 1].children : root)
  const push = (n: RtkNode): void => {
    top().push(n)
  }
  let i = 0
  while (i < raw.length) {
    const next = splitNext(raw, i)
    if (next === null) {
      const rest = raw.slice(i)
      if (rest !== '') push({ t: 'text', v: rest })
      break
    }
    if (next.at > i) push({ t: 'text', v: raw.slice(i, next.at) })
    i = next.at + next.len
    if (next.kind === 'mark') {
      const key = next.m[1]
      if (key === 'RT') push({ t: 'br' })
      else if (key === 'PLAYER_NAME') push({ t: 'ph', key })
      else if (/^SEX(\d+)$/.test(key)) push({ t: 'sex', n: Number(key.slice(3)) })
      else if (IGNORABLE.has(key) || IGNORABLE_A.test(key) || key === 'W' || key === 'SEX') {
        /* 忽略（==SEX== 无编号为空占位） */
      } else push({ t: 'text', v: next.m[0] })
      continue
    }
    const closing = next.m[1] === '/'
    const name = next.m[2]
    const arg = (next.m[3] ?? '').trim()
    if (closing) {
      const f = stack.pop()
      if (f !== undefined) {
        if (f.kind === 'wrap') f.children.forEach((x) => push(x))
        else if (f.kind === 'ruby') push({ t: 'ruby', note: f.note ?? '', children: f.children })
        else if (f.kind === 'size') push({ t: 'size', v: Number(f.v ?? 0), children: f.children })
        else if (f.kind === 'color') push({ t: 'color', v: String(f.v ?? ''), children: f.children })
        else if (f.kind === 'align') push({ t: 'align', v: String(f.v ?? ''), children: f.children })
        else f.children.forEach((x) => push(x))
      }
      continue
    }
    if (name === 'r') {
      stack.push({ kind: 'ruby', note: arg, children: [] })
    } else if (name === 'size') {
      stack.push({ kind: 'size', v: Number(arg) || 0, children: [] })
    } else if (name === 'color') {
      stack.push({ kind: 'color', v: arg, children: [] })
    } else if (name === 'align') {
      stack.push({ kind: 'align', v: arg, children: [] })
    } else if (WRAP.has(name)) {
      stack.push({ kind: 'wrap', children: [] })
    } else if (name === 'br') {
      push({ t: 'br' })
    }
  }
  while (stack.length > 0) {
    const f = stack.pop()
    if (f === undefined) continue
    if (f.kind === 'wrap') top().push(...f.children)
    else if (f.kind === 'ruby') push({ t: 'ruby', note: f.note ?? '', children: f.children })
    else if (f.kind === 'size') push({ t: 'size', v: Number(f.v ?? 0), children: f.children })
    else if (f.kind === 'color') push({ t: 'color', v: String(f.v ?? ''), children: f.children })
    else if (f.kind === 'align') push({ t: 'align', v: String(f.v ?? ''), children: f.children })
    else top().push(...f.children)
  }
  return root
}
/** 求纯文本（ruby 取本体、占位符/性别代词替换）。 */
export function plainOfRaw(raw: string, ph: MarkupPlaceholders = {}): string {
  const walk = (nodes: RtkNode[]): string =>
    nodes
      .map((n) => {
        if (n.t === 'text') return n.v
        if (n.t === 'br') return '\n'
        if (n.t === 'ruby') return walk(n.children)
        if (n.t === 'ph') return ph[n.key] ?? '==' + n.key + '=='
        if (n.t === 'sex') return ph['SEX' + String(n.n)] ?? 'TA'
        return walk(n.children)
      })
      .join('')
  return walk(parseMarkup(raw)).replace(/\n{3,}/g, '\n\n').trim()
}

/** 资源名/空文本判定用的极简剥离。 */
export function bareText(raw: string, ph: MarkupPlaceholders = {}): string {
  return plainOfRaw(raw, ph).replace(/\s+/g, '')
}
