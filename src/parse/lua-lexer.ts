/**
 * ① Lua 词法 —— 对齐 reference/upstream-archive/lua_lexer.py
 * `\ddd` / `\xNN` 转义按单字节还原（String.fromCharCode），
 * 字节串随后在 text-rules.decodeBytes 做 latin-1 → UTF-8 重解码。
 */

export interface SourcePos {
  stem?: string
  offset: number
  line: number
  col: number
}

export function posToString(pos: SourcePos): string {
  return `${pos.stem ?? '<text>'} line ${pos.line} col ${pos.col}`
}

export type TokenKind =
  | '{'
  | '}'
  | ','
  | ';'
  | '='
  | '['
  | ']'
  | 'string'
  | 'number'
  | 'ident'
  | 'eof'

export interface Token {
  kind: TokenKind
  value: string | number | null
  pos: SourcePos
}

export class LuaLexError extends Error {
  readonly pos?: SourcePos

  constructor(msg: string, pos?: SourcePos) {
    super(pos ? `${msg} at ${posToString(pos)}` : msg)
    this.name = 'LuaLexError'
    this.pos = pos
  }
}

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y
const NUM = /-?\d+(?:\.\d+)?/y
const LONG_OPEN = /\[=*\[/y
const DEC = /\d{1,3}/y
const HEX = /[0-9A-Fa-f]{2}/y

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  '"': '"',
  "'": "'",
  '\\': '\\',
}

function matchAt(re: RegExp, text: string, index: number): RegExpExecArray | null {
  re.lastIndex = index
  return re.exec(text)
}

function countNewlines(seg: string): number {
  let nl = 0
  for (const ch of seg) if (ch === '\n') nl++
  return nl
}

interface Lexed {
  content: string
  stop: number
  line: number
  col: number
}

export function tokenize(text: string, stem?: string): Token[] {
  const toks: Token[] = []
  const n = text.length
  let i = 0
  let line = 1
  let col = 1

  const pos = (off?: number, ln?: number, c?: number): SourcePos => ({
    stem,
    offset: off ?? i,
    line: ln ?? line,
    col: c ?? col,
  })

  function bump(k: number): void {
    const seg = text.slice(i, i + k)
    const nl = countNewlines(seg)
    if (nl > 0) {
      line += nl
      col = k - seg.lastIndexOf('\n')
    } else {
      col += k
    }
    i += k
  }

  /** i0 指向 '['：读长字符串/长注释体。未匹配返回 null。 */
  function readLong(i0: number, line0: number, col0: number): Lexed | null {
    const m = matchAt(LONG_OPEN, text, i0)
    if (!m) return null
    const close = ']' + m[0].slice(1, -1) + ']'
    const start = m.index + m[0].length
    const end = text.indexOf(close, start)
    if (end < 0) {
      throw new LuaLexError('unterminated long string/comment', pos(i0, line0, col0))
    }
    let content = text.slice(start, end)
    if (content.startsWith('\r\n')) content = content.slice(2)
    else if (content.startsWith('\n') || content.startsWith('\r')) content = content.slice(1)
    const stop = end + close.length
    const seg = text.slice(i0, stop)
    const nl = countNewlines(seg)
    const nline = line0 + nl
    const ncol = nl > 0 ? seg.length - seg.lastIndexOf('\n') : col0 + seg.length
    return { content, stop, line: nline, col: ncol }
  }

  /** i0 指向开引号：读短字符串。 */
  function readQuote(q: string, i0: number, line0: number, col0: number): Lexed {
    const out: string[] = []
    let j = i0 + 1
    let ln = line0
    let c = col0 + 1
    for (;;) {
      if (j >= n) throw new LuaLexError('unterminated string', pos(i0, line0, col0))
      const ch = text[j] as string
      if (ch === '\\') {
        if (j + 1 >= n) throw new LuaLexError('unterminated string', pos(i0, line0, col0))
        const e = text[j + 1] as string
        if (e in ESCAPES) {
          out.push(ESCAPES[e] as string)
          j += 2
          c += 2
        } else if (e === '\n') {
          out.push('\n') // 反斜杠续行
          j += 2
          ln += 1
          c = 1
        } else if (e >= '0' && e <= '9') {
          const m = matchAt(DEC, text, j + 1) // \ddd
          if (!m) throw new LuaLexError('invalid decimal escape', pos(j, ln, c))
          const v = Number.parseInt(m[0], 10)
          if (v > 255) {
            throw new LuaLexError(`decimal escape too large: \\${m[0]}`, pos(j, ln, c))
          }
          out.push(String.fromCharCode(v))
          j = m.index + m[0].length
          c += 1 + m[0].length
        } else if (e === 'x') {
          const m = matchAt(HEX, text, j + 2) // \xNN
          if (!m) throw new LuaLexError('invalid \\x escape', pos(j, ln, c))
          out.push(String.fromCharCode(Number.parseInt(m[0], 16)))
          j += 4
          c += 4
        } else {
          out.push(e) // 其余 \c 取字面 c（与参考实现一致）
          j += 2
          c += 2
        }
        continue
      }
      if (ch === q) return { content: out.join(''), stop: j + 1, line: ln, col: c + 1 }
      if (ch === '\n') {
        out.push(ch) // 参考实现允许字符串内含裸换行
        j += 1
        ln += 1
        c = 1
        continue
      }
      out.push(ch)
      j += 1
      c += 1
    }
  }

  while (i < n) {
    const c0 = text[i] as string
    if (c0 === ' ' || c0 === '\t' || c0 === '\r' || c0 === '\n') {
      bump(1)
      continue
    }
    if (c0 === '-' && text.startsWith('--', i)) {
      const r = readLong(i + 2, line, col + 2)
      if (r !== null) {
        i = r.stop
        line = r.line
        col = r.col
        continue
      }
      const nl = text.indexOf('\n', i)
      bump((nl < 0 ? n : nl + 1) - i)
      continue
    }
    if (c0 === '{' || c0 === '}' || c0 === ',' || c0 === ']' || c0 === ';') {
      toks.push({ kind: c0, value: c0, pos: pos() })
      bump(1)
      continue
    }
    if (c0 === '=' && !text.startsWith('==', i)) {
      toks.push({ kind: '=', value: '=', pos: pos() })
      bump(1)
      continue
    }
    if (c0 === '"' || c0 === "'") {
      const p = pos()
      const r = readQuote(c0, i, line, col)
      toks.push({ kind: 'string', value: r.content, pos: p })
      i = r.stop
      line = r.line
      col = r.col
      continue
    }
    if (c0 === '[') {
      const p = pos()
      const r = readLong(i, line, col)
      if (r === null) {
        toks.push({ kind: '[', value: '[', pos: p })
        bump(1)
        continue
      }
      toks.push({ kind: 'string', value: r.content, pos: p })
      i = r.stop
      line = r.line
      col = r.col
      continue
    }
    const num = matchAt(NUM, text, i)
    if (num) {
      const t = num[0]
      toks.push({
        kind: 'number',
        value: t.includes('.') ? Number.parseFloat(t) : Number.parseInt(t, 10),
        pos: pos(),
      })
      bump(t.length)
      continue
    }
    const id = matchAt(IDENT, text, i)
    if (id) {
      toks.push({ kind: 'ident', value: id[0], pos: pos() })
      bump(id[0].length)
      continue
    }
    throw new LuaLexError(`unexpected character ${JSON.stringify(c0)}`, pos())
  }

  toks.push({ kind: 'eof', value: null, pos: pos() })
  return toks
}
