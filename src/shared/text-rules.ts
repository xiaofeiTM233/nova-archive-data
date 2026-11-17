/**
 * 文本规则 —— 对齐 reference/upstream-archive/text_rules.py 的职责子集。
 *
 * - decodeBytes：词法层把 \ddd 还原成了单字节字符，这里做 latin-1 → UTF-8 重解码。
 *   这是中文正确显示的关键（旧方案翻车点之一）。
 * - 引擎标记：==RT==（换行）/ ==W==（停顿）/ ==PLAYER_NAME==（主角名占位）。
 *   ⚠️ NONLOG_PREFIX 为推测值（参考实现的 text_rules.py 未随包提供），Phase 1 对拍确认。
 */

const utf8Decoder = new TextDecoder('utf-8')

/** 把词法层产出的「单字节字符序列」按 UTF-8 重解码；已有真 Unicode 字符的位置直通。 */
export function decodeBytes(s: string): string {
  let out = ''
  let bytes: number[] = []
  const flush = (): void => {
    if (bytes.length === 0) return
    out += utf8Decoder.decode(Uint8Array.from(bytes))
    bytes = []
  }
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (code <= 0xff) {
      bytes.push(code)
    } else {
      flush()
      out += ch
    }
  }
  flush()
  return out
}

export const MARKER_LINE_BREAK = '==RT=='
export const MARKER_PAUSE = '==W=='
export const MARKER_PLAYER_NAME = '==PLAYER_NAME=='

/**
 * 非入日志帧前缀（动画帧折叠用）。实测值：stm08_18_b 里 57 帧淡入序列全部以
 * `_NOT_IN_LOG_` 开头（下划线包夹，没有 `==`），此前猜测的 `==NOT_IN_LOG==` 认不出。
 */
export const NONLOG_PREFIX = '_NOT_IN_LOG_'

/** 去掉引擎标记，得到纯文本（==RT==→换行，==W==→删除，占位符保留语义）。 */
export function plainText(s: string): string {
  return s
    .replaceAll(MARKER_LINE_BREAK, '\n')
    .replaceAll(MARKER_PAUSE, '')
    .trim()
}

/** 资源名判定（推测规则，Phase 1 对拍）：裸资源键 → 立绘/贴纸占位而非台词。 */
export function isResourceName(s: string): boolean {
  if (s.length < 3) return false
  return /^[A-Za-z][A-Za-z0-9_]*(\/[A-Za-z0-9_]+)*$/.test(s)
}

/** 签名：用于动画帧比较的归一化文本。 */
export function textSignature(s: string): string {
  return plainText(s).replace(/\s+/g, '')
}

/** 相邻帧签名比较（逐元素）。 */
export function relatedSignatures(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  return a.every((x, i) => x === b[i])
}

/**
 * 台词变体偏好 —— 对应游戏 ProcAvgTextContentFallback 的三个入参
 * （utils.lua: sTextLan / sVoLan / bIsMale）。
 * 游戏把同一句话存成中文女 / 中文男 / 日文女 / 日文男四个槽位，
 * 文本语言决定主表，语音语言决定字幕跟哪一版配音走，性别决定男/女版。
 */
export interface TextPrefs {
  textLang: 'cn' | 'jp'
  voiceLang: 'cn' | 'jp'
  male: boolean
}

/** 与游戏 CN 客户端一致：中文文本 + 日语配音 + 女主。 */
export const DEFAULT_TEXT_PREFS: TextPrefs = { textLang: 'cn', voiceLang: 'jp', male: false }

/** 变体四槽位在 param 里的下标（0 基）：中文女 / 中文男 / 日文女 / 日文男。 */
export function textVariantSlots(cmd: string): [number, number, number, number] {
  // SetBubble 前面还有说话的立绘/表情槽，四段文本整体后移（对齐 avgbubblectrl.lua 的 3/6/9/10）
  return cmd === 'SetBubble' ? [2, 5, 8, 9] : [2, 6, 7, 8]
}

/**
 * 按游戏回退表取文本：先按「文本语言 + 语音语言 + 性别」拼出候选序列，再从后往前取第一个非空。
 * 语音语言的作用就是这句台词的分叉来源——游戏里中配和日配的字幕不是同一版翻译。
 */
export function pickVariant(v: string[], prefs: TextPrefs): string {
  const cnF = v[0] ?? ''
  const cnM = v[1] ?? ''
  const jpF = v[2] ?? ''
  const jpM = v[3] ?? ''
  const jpText = prefs.textLang === 'jp'
  const sameF = jpText ? jpF : cnF
  const sameM = jpText ? jpM : cnM
  const otherF = jpText ? cnF : jpF
  const otherM = jpText ? cnM : jpM
  const list = [sameF]
  // 日文文本模式下日文缺失才回退中文本语言（游戏 MULTI_LANGUAGE_GENDER_TEXT_COMPATIBLE）
  if (jpText && sameF === '') list.push(otherF)
  if (prefs.male) {
    list.push(sameM)
    if (jpText && sameM === '') list.push(otherM)
  }
  // 字幕跟配音走：游戏把配音语言的变体接在候选表末尾，所以它们优先级最高
  if (prefs.voiceLang !== prefs.textLang) list.push(otherF)
  if (prefs.male && prefs.voiceLang !== prefs.textLang) list.push(otherM)
  for (let i = list.length - 1; i >= 0; i--) if (list[i] !== '') return list[i]
  return ''
}

/** 从命令 param 里按偏好取这句台词（原始标记文本，未过 markup）。 */
export function resolveVariantText(param: unknown[], cmd: string, prefs: TextPrefs): string {
  const v = textVariantSlots(cmd).map((i) => {
    const raw = param[i]
    return typeof raw === 'string' ? raw : ''
  })
  return pickVariant(v, prefs)
}
