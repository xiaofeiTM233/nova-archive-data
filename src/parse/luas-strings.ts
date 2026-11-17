/**
 * LuaS 字节码（Lua 5.3 变体，签名为 ESC+"Lua"+0x53）字符串提取器。
 *
 * 游戏解包出的 family 剧本（bbm / dp 单复篇 / cg_npc 系列）是编译后的 Lua 5.3 chunk，
 * 但字符串 size 前缀是 **1 字节**（非标准 5.3 的 8 字节 size_t）。
 * 这里不做完整反编译：利用 chunk 内字符串以 0 结尾、且中文字符串
 * （标题/对话）在常量表里以合法 UTF-8 存放这一特征，按 0 字节切段后
 * 挑含 CJK 且无替换符的段还原。
 *
 * 已知 SetIntro 标题模式（实测）：常量段形如
 *   "cmd\tSetIntro\tparam\tep_mainline_001\n第一话<title>"
 * dp_* 委托短篇无 SetIntro，标题取首条 SetTalk 文本。
 */

export const LUA_SIGNATURE = 0x1b4c7561 // "\x1bLua" LE

export interface LuasIntro {
  /** SetIntro 标题（含「第N话」前缀），无 SetIntro 时 undefined */
  title?: string
  /** dp_* 兜底：首条 SetTalk 文本 */
  firstTalk?: string
  /** SetBubble 首个说话人 avg1_NNN（bbm 族） */
  bubbleSpeaker?: string
}

/** 是否为 LuaS/Lua 5.3 字节码（看 4 字节签名）。 */
export function isLuasBytes(buf: Uint8Array): boolean {
  return buf.length > 4 &&
    buf[0] === 0x1b && buf[1] === 0x4c && buf[2] === 0x75 && buf[3] === 0x61
}

/** 挑出字节流中的中文段（按 \0 切段，latin1→utf8 还原，含 CJK 且无替换符）。 */
export function extractZhStrings(buf: Uint8Array): string[] {
  const latin = Buffer.from(buf).toString('latin1')
  const out: string[] = []
  for (const seg of latin.split('\0')) {
    if (seg.length < 4) continue
    const t = Buffer.from(seg, 'latin1').toString('utf8')
    if (/[\u4e00-\u9fff]/.test(t) && !t.includes('\uFFFD')) out.push(t)
  }
  return out
}

/**
 * 从字节码提取 SetIntro 标题等 intro 信息。
 *
 * 字节码常量段里的可见字符串带 Lua 的**长度前缀控制字节**（实测模式）：
 *   \u0004\u00NN + 标题 + \u0014[\u00NN] + 简介 + \u0013
 * 其中 \u0004 开启字符串、\u0014 分隔标题与简介、\u0013 收尾。
 * SetIntro 段模式：`…SetIntro…param…ep_mainline_001…第一话<title>\u0014<summary>\u0013`；
 * dp_* 委托短篇无 SetIntro，标题取首条 SetTalk 文本。
 */
export function extractIntroFromLuas(buf: Uint8Array): LuasIntro {
  const segs = extractZhStrings(buf)
  let title: string | undefined
  let firstTalk: string | undefined
  let bubbleSpeaker: string | undefined
  /**
   * 清洗标题：先去前导控制字节（长度前缀 \u0004\u00NN 等），
   * 再在标题结束后第一个控制字节处截断（简介的分隔符不固定，
   * 实测有 \u0014 / \u0004<长度> / \u0013 等），最后去掉 ==xx== 语音标记。
   */
  const cleanTitle = (raw: string): string => {
    // eslint-disable-next-line no-control-regex -- 长度前缀/分隔符本就是控制字节，需按字节范围匹配
    const body = raw.replace(/^[\u0000-\u001f]+/, '')
    // eslint-disable-next-line no-control-regex -- 同上，在首个控制字节处截断标题
    const cut = body.search(/[\u0000-\u001f]/)
    const head = cut >= 0 ? body.slice(0, cut) : body
    return head.replace(/==\w+==/g, '').trim()
  }
  for (const seg of segs) {
    // SetIntro 标题：段里含 SetIntro 与「第N话/篇/章」，标题取其后部分
    if (title === undefined && /SetIntro/.test(seg)) {
      const m = seg.match(/第[一二三四五六七八九十\d]+[话篇章]([\s\S]*)$/)
      if (m) title = cleanTitle(m[1])
    }
    // SetBubble 说话人：段含 SetBubble 且带 avg1_NNN
    if (bubbleSpeaker === undefined && /SetBubble/.test(seg)) {
      const m = seg.match(/avg1_(\d{3})/)
      if (m) bubbleSpeaker = 'avg1_' + m[1]
    }
    // dp 兜底标题：SetTalk 后的第一个中文句（段模式 "…SetTalk…<text>"）
    if (firstTalk === undefined && /SetTalk/.test(seg)) {
      const m = seg.match(/SetTalk[\s\S]*?([\u4e00-\u9fff][^]*?)(?:avg_emoji|\s*$)/)
      if (m) firstTalk = cleanTitle(m[1])
    }
  }
  return { title, firstTalk, bubbleSpeaker }
}
