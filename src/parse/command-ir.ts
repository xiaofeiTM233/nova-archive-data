/**
 * ③ 命令 IR —— 对齐 reference/upstream-archive/command_ir.py
 * 给每条命令一个「文档序稳定 idx」作为唯一身份：
 * 分支跳转 / 回放定位 / 检索命中 / 动画帧折叠全部用 idx 表达。
 */
import { LuaTable, type LuaValue } from './lua-parser'

export interface Command {
  /** 剧本内 0 起文档序编号（仅计带 cmd 字段的记录） */
  idx: number
  cmd: string
  /** 恒为表；标量/缺省包装为单元素表（容忍尾部多余槽位） */
  param: LuaTable
}

/** 解析出的根表 → [Command]：只收带非空 cmd 的记录。 */
export function buildCommands(recs: LuaValue): Command[] {
  const out: Command[] = []
  const list = recs instanceof LuaTable ? recs : new LuaTable()
  for (const r of list) {
    if (!(r instanceof LuaTable)) continue
    const cmd = r.get('cmd')
    if (typeof cmd !== 'string' || cmd.length === 0) continue
    const p = r.get('param')
    const param =
      p instanceof LuaTable
        ? p
        : p === null || p === undefined
          ? new LuaTable()
          : new LuaTable([p])
    out.push({ idx: out.length, cmd, param })
  }
  return out
}

/** 便捷取参：越界/缺省安全。 */
export function paramAt(cmd: Command, index: number): unknown {
  return cmd.param[index] ?? null
}
