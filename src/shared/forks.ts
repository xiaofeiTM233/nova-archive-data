/**
 * 四套选项方言解析 —— 对齐 reference/upstream-archive/passes.py fork_options。
 * 输入为 JSON 命令的 param 数组（plain array），按方言分别取位。
 */
import { DEFAULT_TEXT_PREFS, pickVariant, type TextPrefs } from './text-rules'

export interface ChoiceOption {
  title: string
  desc: string
  ev: string
  /** 同一选项的其他版本（男女主 / 中配日配字幕），检索用 */
  variants?: string[]
}

export type ForkKind = 'major' | 'personality' | 'generic' | 'phone'

export const FORK_DEFS: Record<string, ForkKind> = {
  SetMajorChoice: 'major',
  SetPersonalityChoice: 'personality',
  SetChoiceBegin: 'generic',
  SetPhoneMsgChoiceBegin: 'phone',
}

export interface ForkResult {
  prompt: string
  options: ChoiceOption[]
}

type Param = unknown[]

function slot(p: Param, i: number, empty = ''): string {
  const v = i < p.length ? p[i] : undefined
  return typeof v === 'string' ? v : empty
}

/** 同一条选项的其他版本（去重、去掉与当前版本同文者）。 */
function othersOf(cells: string[], picked: string): string[] | undefined {
  const out: string[] = []
  for (const c of cells) if (c !== '' && c !== picked && !out.includes(c)) out.push(c)
  return out.length > 0 ? out : undefined
}

function slotArr(p: Param, i: number): Param {
  const v = i < p.length ? p[i] : undefined
  return Array.isArray(v) ? (v as Param) : []
}

export function forkOptions(kind: ForkKind, p: Param, textPrefs?: TextPrefs): ForkResult {
  const prefs = textPrefs ?? DEFAULT_TEXT_PREFS
  const strings = p.filter((x): x is string => typeof x === 'string')
  if (kind === 'major') {
    const options: ChoiceOption[] = []
    const prefabs: number[] = []
    strings.forEach((s, i) => {
      if (s.startsWith('AvgChoice_')) prefabs.push(i)
    })
    for (let n = 0; n < prefabs.length; n++) {
      const seg = strings.slice(prefabs[n] + 1, n + 1 < prefabs.length ? prefabs[n + 1] : undefined)
      if (seg.length === 0) continue
      const title = seg[0]
      const desc = seg.length > 1 && !/^[EC][A-Za-z0-9_]*$/.test(seg[1]) ? seg[1] : ''
      const ev = seg.slice(1).find((s) => /^E[A-Za-z0-9_]+$/.test(s)) ?? ''
      if (title) options.push({ title, desc, ev })
    }
    const prompt = [...strings].reverse().find((s) => !s.startsWith('AvgChoice_') && !s.startsWith('avg_emoji') && /[？?]/.test(s)) ?? ''
    return { prompt, options }
  }
  if (kind === 'phone') {
    // 男主版三项接在女主版之后（avg_5_phonectrl.lua: 中配偏移 0 / 男配偏移 3）
    const options: ChoiceOption[] = []
    for (let i = 1; i <= 3; i++) {
      const cells = [slot(p, i), slot(p, i + 3)]
      const t = pickVariant(cells, prefs)
      if (t) options.push({ title: t, desc: '', ev: '', variants: othersOf(cells, t) })
    }
    return { prompt: '', options }
  }
  if (kind === 'generic') {
    // 四列 = 中文女 / 中文男 / 日文女 / 日文男（avg_7_choicectrl.lua 的 4/11/13/14）
    const columns = [3, 10, 12, 13].map((i) => slotArr(p, i))
    const options: ChoiceOption[] = []
    for (let i = 0; i < 4; i++) {
      const cells = columns.map((c) => slot(c, i))
      const t = pickVariant(cells, prefs)
      if (t) options.push({ title: t, desc: '', ev: '', variants: othersOf(cells, t) })
    }
    // generic 方言**没有提示语槽位**：全库 527 条 SetChoiceBegin 逐槽统计，
    // p[1]/[4]/[5]/[8]/[9]/[11] 恒为 0 或空，p[6]/[7] 是固定串（"a"/"002"），
    // p[2]/[11] 数组恒空，有文本的只有 p[3]（中文女选项列，539 项）与 p[12]（日配版选项列，257 项）。
    // 问句直接写在选项标题里（539 项中 136 项带问号），所以这里返回空串是对的。
    return { prompt: '', options }
  }
  // personality：直觉/分析/混沌三轴，男主版三项在 10-12、男版问句在 13
  // （avg_7_personalitychoicectrl.lua 要求三项都非空才整体切换，否则沿用女主版）
  const maleAll = prefs.male && [10, 11, 12].every((i) => slot(p, i) !== '')
  const options: ChoiceOption[] = []
  for (let i = 0; i < 3; i++) {
    const cells = [slot(p, i + 2), slot(p, i + 10)]
    const t = maleAll ? cells[1] : cells[0]
    if (t) options.push({ title: t, desc: '', ev: '', variants: othersOf(cells, t) })
  }
  const malePrompt = prefs.male ? slot(p, 13) : ''
  return { prompt: malePrompt !== '' ? malePrompt : slot(p, 8), options }
}
