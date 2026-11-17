/**
 * 时间标记识别：检索结果行要回答「这句话发生在什么时候」。
 * 数据里只有 SetSceneHeading 带结构化时间，其余时间只能从旁白文字里按词形识别；
 * 年份与年代词单独认（「星塔历996年」「遥远的过去」），因为它们一旦出现就整篇持续有效，
 * 与日期/时钟的生命周期不同。
 */

/** 年份写法：星塔历996年 / 前星塔历 4 年。 */
const YEAR = /(?:前)?星塔历\s*\d{1,4}\s*年/

/**
 * 年代词：与年份同一级别的标记（出现即整篇生效）。
 * 只收明确指代年代的词：像「古代」「从前」「当年」这类既可能是纪年、也可能只是叙述口吻，
 * 一旦收进来就会把整篇的时间标错。
 */
const ERA_PHRASES: readonly string[] = ['遥远的过去']

/** 按「越具体越优先」排列：一条文本同时出现月日与时钟时取月日。 */
const PATTERNS: readonly RegExp[] = [
  /[^\s，。！？、,.!?\d年日]{1,3}月\s*\d{1,2}\s*日/,
  /第[一二三四五六七八九十百零两0-9]{1,3}[天日夜]/,
  // 时钟：两位数小时制，前后不能再粘数字（否则「109:58」这种比分会被当成时间）
  /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/,
]

/** 文本里的年份标记（空格归一化后去掉，显示更紧凑）；没有则空串。 */
export function yearMarkerIn(text: string): string {
  const m = YEAR.exec(text)
  return m === null ? '' : m[0].replace(/\s+/g, '')
}

/** 文本里的年代标记：年份优先，其次年代词；都没有则空串。 */
export function eraMarkerIn(text: string): string {
  const year = yearMarkerIn(text)
  if (year !== '') return year
  return eraPhraseIn(text)
}

/** 文本里的年代词（「遥远的过去」）；没有则空串。 */
export function eraPhraseIn(text: string): string {
  for (const phrase of ERA_PHRASES) {
    if (text.includes(phrase)) return phrase
  }
  return ''
}

/** 文本里的日期/时钟标记（空格归一化）；没有则空串。 */
export function timeMarkerIn(text: string): string {
  for (const re of PATTERNS) {
    const m = re.exec(text)
    if (m !== null) return m[0].replace(/\s+/g, ' ').trim()
  }
  return ''
}
