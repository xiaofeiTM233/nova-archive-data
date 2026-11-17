/**
 * ② Lua 语法 —— 对齐 reference/upstream-archive/lua_parser.py
 * 只解析数据表：数组项 / 命名键 / 括号键 / true-false-nil / return 前缀。
 */
import { LuaLexError, posToString, tokenize, type SourcePos, type Token } from './lua-lexer'

export class LuaError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'LuaError'
  }
}

/** Lua table：数组项（本类自身）+ 命名键（pairs）+ 源位置。 */
export class LuaTable extends Array<unknown> {
  pairs: Record<string, unknown> = {}
  pos: SourcePos | undefined

  constructor(items: readonly unknown[] = [], pairs: Record<string, unknown> = {}) {
    // 逐项 push：大表（数千条命令）下展开传参会触发 V8 参数上限
    super()
    for (const item of items) this.push(item)
    this.pairs = pairs
  }

  get(key: string, defaultValue: unknown = null): unknown {
    const v = this.pairs[key]
    return v === undefined ? defaultValue : v
  }

  /** 取第 i 项；越界或非字符串返回 ""。 */
  text(i = 0): string {
    const v = this[i]
    return typeof v === 'string' ? v : ''
  }
}

export type LuaValue = LuaTable | string | number | boolean | null

class Parser {
  private readonly tokens: Token[]
  private readonly stem: string | undefined
  private i = 0

  constructor(tokens: Token[], stem?: string) {
    this.tokens = tokens
    this.stem = stem
  }

  private peek(): Token {
    return this.tokens[this.i] as Token
  }

  private advance(): Token {
    const t = this.tokens[this.i] as Token
    if (this.i < this.tokens.length - 1) this.i += 1
    return t
  }

  private at(kind: Token['kind']): boolean {
    return this.peek().kind === kind
  }

  private expect(kind: Token['kind']): Token {
    const t = this.advance()
    if (t.kind !== kind) throw new LuaError(`expected ${kind} at ${posToString(t.pos)}`)
    return t
  }

  private value(): LuaValue {
    if (this.at('{')) return this.table()
    const t = this.peek()
    if (t.kind === 'ident' && t.value === 'return') {
      this.advance()
      return this.value()
    }
    return this.scalar()
  }

  private scalar(): LuaValue {
    const t = this.peek()
    if (t.kind === 'string' || t.kind === 'number') {
      this.advance()
      return t.value as string | number
    }
    if (t.kind === 'ident') {
      this.advance()
      if (t.value === 'true') return true
      if (t.value === 'false') return false
      if (t.value === 'nil') return null
      return t.value
    }
    throw new LuaError(`bad value ${JSON.stringify(t.value)} at ${posToString(t.pos)}`)
  }

  private table(): LuaTable {
    const open = this.advance() // '{'
    const items: unknown[] = []
    const pairs: Record<string, unknown> = {}
    for (;;) {
      if (this.at('eof')) {
        throw new LuaError(`unterminated table at ${posToString(open.pos)}`)
      }
      if (this.at('}')) {
        this.advance()
        break
      }
      let key: string | number | null = null
      if (this.at('ident') && this.tokens[this.i + 1]?.kind === '=') {
        key = String(this.advance().value)
        this.advance() // '='
      } else if (this.at('[')) {
        this.advance()
        key = this.scalar() as string | number
        this.expect(']')
        this.expect('=')
      }
      const v = this.value()
      if (key !== null) pairs[String(key)] = v
      else items.push(v)
      if (this.at(',') || this.at(';')) this.advance()
    }
    const tbl = new LuaTable(items, pairs)
    tbl.pos = open.pos
    return tbl
  }

  parse(): LuaValue {
    if (this.at('eof')) {
      throw new LuaError(`unexpected end at ${this.stem ?? '<text>'}`)
    }
    return this.value()
  }
}

/** 解析 Lua 文本，返回文件中第一个值（跳过前导 return）。 */
export function parseLua(text: string, stem?: string): LuaValue {
  let tokens: Token[]
  try {
    tokens = tokenize(text, stem)
  } catch (err) {
    if (err instanceof LuaLexError) throw new LuaError(err.message)
    throw err
  }
  return new Parser(tokens, stem).parse()
}
