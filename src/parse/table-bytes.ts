/**
 * 通用 .bytes 数值表解析器（适用于所有已见版本与布局）。
 *
 * 表容器头（"旧魔数"格式，story/chat 等全部 369 张表在 2026-10 与 2025-10 两代解包数据中一致）：
 *   u32 magic 0x00039354 + u16 版本串长 + 版本串("0.1.0.2") + 标志字节×2 + u32 行数
 *   头长 = 8 + verLen + 2 + 4 = 14 + verLen + ... 即行区起点 = 8 + verLen + 2 + 4。
 *   （旧实现硬编码行区 @19，恰为 verLen=7 时的特例；本模块按 verLen 计算，兼容任意版本串长。）
 *
 * 行布局（全库 369 张表实测 4 种，按 key 有无/类型区分）：
 *   A-key     [u32 key][u16 msgLen][pb]   324 张（story/chat/buff…，本项目消费的全部四张）
 *   A-nokey   [u16 msgLen][pb]            29 张（drop/battlepass/signin/rank…）
 *   B-strkey  [u16 keyLen][utf8 key][u16 msgLen][pb]  13 张（uitext/config/topbar/attribute…）
 *   C-u64key  [u32 key][u32 unk][u16 msgLen][pb]      3 张（monstervaluetemplete 系列）
 *
 * 行消息为标准 protobuf：tag varint = field<<3 | wireType（0/1/2/5）。
 *
 * 设计原则：宁抛错不错解 —— 任何截断/越界/field 0/未知 wire type/行数不符都抛错。
 */

export const TABLE_MAGIC = 0x00039354

/** 行布局种类 */
export type RowLayout = 'A-key' | 'A-nokey' | 'B-strkey' | 'C-u64key'

export interface PbField { f: number; w: number; v: number | Uint8Array }
export interface TableRow {
  /** A-key/C-u64key: u32 key；B-strkey: utf8 键名；A-nokey: undefined */
  key?: number | string
  /** C-u64key 第二个 u32（语义未知），其余布局无 */
  unk?: number
  fields: PbField[]
}
export interface ParsedTable {
  version: string
  layout: RowLayout
  rows: TableRow[]
}

function pbReadVarint(buf: Uint8Array, p: number): [bigint, number] {
  let v = 0n
  let shift = 0n
  for (;;) {
    if (p >= buf.length) throw new Error('varint 越界 @' + p)
    const b = buf[p++]
    v |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) return [v, p]
    shift += 7n
    if (shift > 63n) throw new Error('varint 超长 @' + p)
  }
}

/** 解析单条 protobuf 行消息（[start,end) 区间），fail-fast。 */
function parsePbMessage(buf: Uint8Array, start: number, end: number, label: string, rowIdx: number): PbField[] {
  const fields: PbField[] = []
  let q = start
  while (q < end) {
    const [tag, q1] = pbReadVarint(buf, q)
    const f = Number(tag >> 3n)
    const w = Number(tag & 7n)
    if (f === 0) throw new Error(`${label}: 行 ${rowIdx} field 号 0 @${q}`)
    q = q1
    if (w === 0) {
      const [v, q2] = pbReadVarint(buf, q)
      fields.push({ f, w, v: Number(v) })
      q = q2
    } else if (w === 2) {
      const [lv, q2] = pbReadVarint(buf, q)
      const n = Number(lv)
      if (q2 + n > end) throw new Error(`${label}: 行 ${rowIdx} 字段长度越界`)
      fields.push({ f, w, v: buf.slice(q2, q2 + n) })
      q = q2 + n
    } else if (w === 1) {
      if (q + 8 > end) throw new Error(`${label}: 行 ${rowIdx} f64 越界`)
      fields.push({ f, w, v: buf.slice(q, q + 8) })
      q += 8
    } else if (w === 5) {
      if (q + 4 > end) throw new Error(`${label}: 行 ${rowIdx} f32 越界`)
      fields.push({ f, w, v: buf.slice(q, q + 4) })
      q += 4
    } else {
      throw new Error(`${label}: 行 ${rowIdx} 未知 wire type ${w} @${q}`)
    }
  }
  if (q !== end) throw new Error(`${label}: 行 ${rowIdx} 消息未对齐`)
  return fields
}

export interface ParseOptions {
  /** 强制指定行布局（跳过探测）。默认自动：优先 A-key（项目消费表的布局）。 */
  layout?: RowLayout
}

/**
 * 探测行布局：容器头合法时，按 A-key / A-nokey / B-strkey / C-u64key 依次试解首行（并校验可精确消费），
 * 返回第一个成功的布局。全部失败抛错。
 */
function probeLayout(buf: Uint8Array, rowsStart: number, rowCount: number, version: string, label: string): RowLayout {
  const orders: RowLayout[] = ['A-key', 'A-nokey', 'B-strkey', 'C-u64key']
  const errs: string[] = []
  for (const layout of orders) {
    try {
      const rows = parseRowsWithLayout(buf, rowsStart, rowCount, layout, label)
      if (rows.length === rowCount) return layout
      errs.push(`${layout}: 行数不符`)
    } catch (e) {
      errs.push(`${layout}: ${(e as Error).message}`)
    }
  }
  throw new Error(`${label}: 无法识别行布局（版本 ${version}）—— ${errs.join(' | ')}`)
}

function parseRowsWithLayout(buf: Uint8Array, rowsStart: number, rowCount: number, layout: RowLayout, label: string): TableRow[] {
  const rows: TableRow[] = []
  let p = rowsStart
  const u16 = (o: number) => buf[o] | (buf[o + 1] << 8)
  for (let i = 0; i < rowCount; i++) {
    let key: number | string | undefined
    let unk: number | undefined
    if (layout === 'A-key') {
      if (p + 6 > buf.length) throw new Error(`行头截断 @${p}`)
      key = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)
      const len = u16(p + 4)
      const end = p + 6 + len
      if (end > buf.length) throw new Error(`行 ${i} 消息越界`)
      rows.push({ key, fields: parsePbMessage(buf, p + 6, end, label, i) })
      p = end
    } else if (layout === 'A-nokey') {
      if (p + 2 > buf.length) throw new Error(`行头截断 @${p}`)
      const len = u16(p)
      const end = p + 2 + len
      if (end > buf.length) throw new Error(`行 ${i} 消息越界`)
      rows.push({ fields: parsePbMessage(buf, p + 2, end, label, i) })
      p = end
    } else if (layout === 'B-strkey') {
      if (p + 2 > buf.length) throw new Error(`行头截断 @${p}`)
      const klen = u16(p)
      if (p + 2 + klen + 2 > buf.length) throw new Error(`行 ${i} 键截断`)
      key = Buffer.from(buf.slice(p + 2, p + 2 + klen)).toString('utf8')
      p += 2 + klen
      const len = u16(p)
      const end = p + 2 + len
      if (end > buf.length) throw new Error(`行 ${i} 消息越界`)
      rows.push({ key, fields: parsePbMessage(buf, p + 2, end, label, i) })
      p = end
    } else {
      // C-u64key: [u32 key][u32 unk][u16 len][pb]
      if (p + 10 > buf.length) throw new Error(`行头截断 @${p}`)
      key = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)
      unk = buf[p + 4] | (buf[p + 5] << 8) | (buf[p + 6] << 16) | (buf[p + 7] << 24)
      const len = u16(p + 8)
      const end = p + 10 + len
      if (end > buf.length) throw new Error(`行 ${i} 消息越界`)
      rows.push({ key, unk, fields: parsePbMessage(buf, p + 10, end, label, i) })
      p = end
    }
  }
  if (p !== buf.length) throw new Error(`尾部剩余 ${buf.length - p} 字节`)
  return rows
}

/**
 * 解析整张 .bytes 表。自动探测行布局（可用 options.layout 强制），行数与头部声明不符时抛错。
 * 返回 { version, layout, rows }。
 */
export function parseTableBytes(buf: Uint8Array, label = 'table.bytes', options: ParseOptions = {}): ParsedTable {
  if (buf.length < 19 || buf[0] !== (TABLE_MAGIC & 0xff) || buf[1] !== ((TABLE_MAGIC >> 8) & 0xff)
    || buf[2] !== ((TABLE_MAGIC >> 16) & 0xff) || buf[3] !== ((TABLE_MAGIC >> 24) & 0xff)) {
    throw new Error(`${label}: magic 不符，非数值表`)
  }
  const verLen = buf[4] | (buf[5] << 8)
  if (6 + verLen + 6 > buf.length) throw new Error(`${label}: 头部截断`)
  const version = Buffer.from(buf.slice(6, 6 + verLen)).toString('latin1')
  // 标志字节×2（语义未确认，跳过），随后 u32 行数
  const rowsStart = 6 + verLen + 2
  const rowCount = buf[rowsStart] | (buf[rowsStart + 1] << 8) | (buf[rowsStart + 2] << 16) | (buf[rowsStart + 3] << 24)
  const dataStart = rowsStart + 4
  const layout = options.layout ?? probeLayout(buf, dataStart, rowCount, version, label)
  const rows = parseRowsWithLayout(buf, dataStart, rowCount, layout, label)
  if (rows.length !== rowCount) throw new Error(`${label}: 行数不符（头 ${rowCount}，实际 ${rows.length}）`)
  return { version, layout, rows }
}

/** 便捷：把行 fields 折叠成 {field号: 值}（bytes → utf8 字符串，repeated 字段仅取首个）。 */
export function rowToRecord(row: TableRow): Record<number, string | number> {
  const rec: Record<number, string | number> = {}
  for (const { f, w, v } of row.fields) {
    if (rec[f] === undefined) rec[f] = w === 2 ? Buffer.from(v as Uint8Array).toString('utf8') : (v as number)
  }
  return rec
}
