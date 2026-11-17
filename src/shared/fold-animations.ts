/**
 * 动画帧折叠 —— 对齐 reference/upstream-archive passes.fold_animations（简化签名版）。
 * 淡入动画会产生同一句话的多个帧；对每段连续「非入日志帧」run，
 * 若能沿动画链找到已入日志的同文孪生帧则整段跳过，否则保留最后一帧。
 * 注：JSON 命令无 idx 字段，统一用位置序号（与解释器一致）。
 */
import { NONLOG_PREFIX, relatedSignatures, textSignature } from './text-rules'
import type { StoryCommand } from '../data/types'

function sigOf(c: StoryCommand): string[] {
  return [2, 6, 7, 8].map((i) => {
    const v = c.param[i]
    const raw = typeof v === 'string' ? v : ''
    return textSignature(raw.replace(NONLOG_PREFIX, ''))
  })
}

export function computeSkipSet(commands: StoryCommand[]): Set<number> {
  const rows: Array<{ idx: number; inLog: boolean; sig: string[] }> = []
  commands.forEach((c, idx) => {
    if ((c.cmd === 'SetTalk' || c.cmd === 'SetPhoneMsg') && c.param.length >= 3) {
      const raw = c.param[2]
      if (typeof raw === 'string') {
        rows.push({ idx, inLog: !raw.startsWith(NONLOG_PREFIX), sig: sigOf(c) })
      }
    }
  })
  const skip = new Set<number>()
  let i = 0
  while (i < rows.length) {
    if (rows[i].inLog) {
      i++
      continue
    }
    let j = i
    while (j < rows.length && !rows[j].inLog) j++
    const run = rows.slice(i, j)
    const nonempty = run.filter((r) => r.sig.some((s) => s !== ''))
    if (nonempty.length > 0) {
      const last = nonempty[nonempty.length - 1]
      const li = run.indexOf(last)
      let twin = -1
      for (const step of [-1, 1] as const) {
        let k = li + step
        while (k >= 0 && k < run.length && run[k].sig.some((s) => s !== '') && relatedSignatures(run[k].sig, last.sig)) {
          if (run[k].inLog) {
            twin = k
            break
          }
          k += step
        }
        if (twin >= 0) break
      }
      for (const r of run) skip.add(r.idx)
      if (twin < 0) skip.delete(last.idx)
    }
    i = j
  }
  return skip
}
