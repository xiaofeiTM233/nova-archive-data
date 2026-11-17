// src/core/data/speakers.ts
import type { SpeakersDoc } from './types'

/**
 * 说话人 id → 显示名（主角逐个覆盖成玩家当前取名）。
 *
 * 剧本里玩家行的 id 有两套：主角立绘 id（avg3_100 / avg3_101）与编辑器占位 id "1"，
 * 两者在游戏里都显示玩家昵称，所以都要覆盖；旁白 id "0" 的游戏名字本身就是空，
 * 保持空串（渲染层据此不画名牌）。
 */
/**
 * 检索索引里代表玩家的说话人名。
 *
 * 索引要能跨「玩家改名」复用，所以不能把当前取名烤进 docs；主角行的说话人一律落这个哨兵，
 * 展示时再换成玩家当前取名。选 '@player' 是因为剧本里的说话人不是中文名就是 avgN_M 形式的 id。
 */
export const PLAYER_SPEAKER = '@player'

/** 主角在数据表里的原始名字（默认「塞拉」）；旧索引里烤的是它，展示时要一并换掉。 */
function playerRawNames(doc: Readonly<SpeakersDoc> | undefined): ReadonlySet<string> {
  const ids = [...(doc?.player?.speakerIds ?? []), ...(doc?.player?.talkIds ?? [])]
  const out = new Set<string>()
  for (const id of ids) {
    const name = doc?.names?.[id]
    if (name !== undefined && name !== '') out.add(name)
  }
  return out
}

/** 建索引用：主角 id 全部映射成哨兵，其余原样（旁白仍是空串）。 */
export function indexSpeakerNames(doc: Readonly<SpeakersDoc> | undefined): Record<string, string> {
  const out = { ...(doc?.names ?? {}) }
  const ids = [...(doc?.player?.speakerIds ?? []), ...(doc?.player?.talkIds ?? [])]
  for (const id of ids) out[id] = PLAYER_SPEAKER
  return out
}

/** 索引行 → 展示行：把玩家哨兵（以及旧索引里烤死的原始名）换成玩家当前取名。 */
export function relabelPlayerSpeaker<T extends { speaker: string }>(
  rows: readonly T[],
  doc: Readonly<SpeakersDoc> | undefined,
  playerName: string,
): T[] {
  const raw = playerRawNames(doc)
  const hit = (speaker: string): boolean => speaker === PLAYER_SPEAKER || raw.has(speaker)
  return rows.map((row) => (hit(row.speaker) ? { ...row, speaker: playerName } : row))
}

export function speakerNames(
  doc: Readonly<SpeakersDoc> | undefined,
  playerName: string,
): Record<string, string> {
  const base = doc?.names ?? {}
  const ids = [...(doc?.player?.speakerIds ?? []), ...(doc?.player?.talkIds ?? [])]
  if (ids.length === 0) return base
  const out = { ...base }
  for (const id of ids) out[id] = playerName
  return out
}