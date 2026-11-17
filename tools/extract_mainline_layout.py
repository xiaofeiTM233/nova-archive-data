# -*- coding: utf-8 -*-
"""从游戏 UI 资源里提取主线线路图的官方布局（columns/cards/lane）。

游戏线路图没有布局算法：列容器、卡片、连线全是美术在
`ui_mainlineex*.unity3d` 的 `goChapter_{章}` prefab 里手摆的，代码只按名字取节点。
这里把那份手摆结果反算成 `assets/mainline-layout.json`：

- 列 = `Content` 下以数字命名的子节点，顺序即列序
- 卡片 = 列容器 `goGrid` 的子节点，节点名即 avgId
- 车道 = 卡片相对 `Content` 的累计 y，以「卡片最多的那一行」为主道 0，
  按步进离散成整数，再压缩掉空车道（官方 y 有 ±20 的手摆抖动，纯取整会多出空行）

需要 UnityPy（pip install UnityPy）。游戏路径取 NOVA_GAME_DIR，默认为本机安装位置。
产物默认写 assets/mainline-layout.json；`--diff` 可与既有文件逐卡比对车道。
"""
import argparse
import json
import os
import re
import sys

import UnityPy

DEFAULT_GAME_DIR = r"D:\bilibili Game\StellaSora\StellaSora Game\Persistent_Store"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CARD_NAME = re.compile(r"^[A-Za-z]+\d+_")
# 官方 prefab 的纵向间距落在该区间（ch1-6 约 91，ch9/ch10 约 101），越界视为拟合失真
STEP_MIN, STEP_MAX = 86.0, 112.0


def load_bundle(path):
    env = UnityPy.load(path)
    go_name, tr, rt = {}, {}, {}
    for obj in env.objects:
        kind = obj.type.name
        if kind == "GameObject":
            go_name[obj.path_id] = obj.read().m_Name
        elif kind in ("Transform", "RectTransform"):
            data = obj.read_typetree()
            tr[obj.path_id] = data
            if kind == "RectTransform":
                rt[obj.path_id] = data
    return go_name, tr, rt


def walk(go_name, tr, rt, bundle, geometry):
    """返回 {章: [(列名, [(avgId, y), ...]), ...]}，列与卡片都保持 prefab 顺序。"""
    def name_of(tid):
        data = tr.get(tid)
        return None if data is None else go_name.get(data["m_GameObject"]["m_PathID"])

    def offset_y(tid):
        data = rt.get(tid, {})
        return float(data.get("m_AnchoredPosition", {}).get("y", 0.0))

    roots = [tid for tid, data in tr.items() if data["m_Father"]["m_PathID"] == 0]
    chapters = {}
    for root in roots:
        title = name_of(root)
        if title is None or not title.startswith("goChapter_"):
            continue
        chapter = title.split("_", 1)[1]
        content = None
        stack = [root]
        while stack:
            cur = stack.pop()
            if name_of(cur) == "Content":
                content = cur
                break
            stack.extend(child["m_PathID"] for child in tr[cur]["m_Children"])
        if content is None:
            print(f"  ! {title} 没有 Content 节点，跳过")
            continue
        columns = []
        for pos, col in enumerate(tr[content]["m_Children"]):
            col_id = col["m_PathID"]
            col_name = name_of(col_id) or str(pos + 1)
            grid = next((child["m_PathID"] for child in tr[col_id]["m_Children"] if name_of(child["m_PathID"]) == "goGrid"), None)
            cards = []
            if grid is not None:
                # 卡片 y 相对 Content 累计，避免列容器整体位移影响车道判定
                col_dy = offset_y(col_id) + offset_y(grid)
                for card in tr[grid]["m_Children"]:
                    card_id = card["m_PathID"]
                    card_name = name_of(card_id)
                    if card_name is None or not CARD_NAME.match(card_name):
                        if card_name is not None:
                            print(f"  ? {title}/{col_name} 下跳过非卡片节点 {card_name}")
                        continue
                    # 列容器的 goGrid 常带整体 y 偏移（ch8-ch10 最多差 5 个车道），
                    # cumulative 取相对 Content 的累计 y 即游戏真实位置，raw 只取卡片自身坐标
                    y = offset_y(card_id) if geometry == "raw" else col_dy + offset_y(card_id)
                    cards.append((card_name, y))
            columns.append((col_name, cards))
        chapters[chapter] = columns
    return chapters


def fit_step(rows, base):
    """挑让全部卡片最接近整数的步进；误差相同时取平台中位，避免抖动导致步进漂移。"""
    plateau = []
    best = float("inf")
    step = STEP_MIN
    while step <= STEP_MAX:
        err = 0.0
        for _, y in rows:
            ratio = (y - base) / step
            err += abs(ratio - round(ratio))
        if err < best - 1e-9:
            best, plateau = err, [step]
        elif abs(err - best) <= 1e-9:
            plateau.append(step)
        step += 0.05
    return plateau[len(plateau) // 2]


def assign_lanes(rows):
    counts = {}
    for _, y in rows:
        counts[round(y, 1)] = counts.get(round(y, 1), 0) + 1
    # 主道取卡片最多的一行，并列时取最靠近 -275（官方多数章节的主道位置）
    base = min(counts.items(), key=lambda kv: (-kv[1], abs(kv[0] + 275.0)))[0]
    step = fit_step(rows, base)
    raw = {card: int(round((y - base) / step)) for card, y in rows}
    used = sorted(set(raw.values()))
    negatives = len([v for v in used if v < 0])
    remap = {v: i - negatives for i, v in enumerate(used)}
    return {card: remap[v] for card, v in raw.items()}, base, step


def build(chapters):
    layout = {}
    for chapter in sorted(chapters, key=lambda c: int(c) if c.isdigit() else 999):
        columns = chapters[chapter]
        rows = [card for _, cards in columns for card in cards]
        if not rows:
            continue
        lanes, base, step = assign_lanes(rows)
        ordered = {}
        for col_name, cards in columns:
            # 空列也要保留：它是只有时间戳标签的列，列号参与 StoryChapterTimeStamp 取数
            ordered[col_name] = [{"id": card, "lane": lanes[card]} for card, _ in cards]
        layout[chapter] = ordered
        lanes_used = sorted({c["lane"] for cards in ordered.values() for c in cards})
        print(f"  ch{chapter}: 列 {len(ordered)}、卡 {len(rows)}、车道 {lanes_used}、主道 y={base}、步进 {step:.2f}")
    return layout


def diff(existing, generated):
    problems = 0
    for chapter, columns in generated.items():
        old_columns = existing.get(chapter, {})
        for col_name, cards in columns.items():
            old_cards = {c["id"]: c["lane"] for c in old_columns.get(col_name, [])}
            for card in cards:
                if card["id"] not in old_cards:
                    print(f"  + ch{chapter}/{col_name} {card['id']} 不在既有文件")
                    problems += 1
                elif old_cards[card["id"]] != card["lane"]:
                    print(f"  ≠ ch{chapter}/{col_name} {card['id']} 既有 {old_cards[card['id']]} -> 提取 {card['lane']}")
                    problems += 1
    for chapter, columns in existing.items():
        for col_name, cards in columns.items():
            new_cards = {c["id"] for c in generated.get(chapter, {}).get(col_name, [])}
            for card in cards:
                if card["id"] not in new_cards:
                    print(f"  - ch{chapter}/{col_name} {card['id']} 已不存在于 prefab")
                    problems += 1
    return problems


def main():
    parser = argparse.ArgumentParser(description="提取官方主线线路图布局")
    parser.add_argument("--game-dir", default=os.environ.get("NOVA_GAME_DIR", DEFAULT_GAME_DIR))
    parser.add_argument("--out", default=os.path.join(ROOT, "assets", "mainline-layout.json"))
    parser.add_argument("--diff", default=None, help="与既有布局文件逐卡比对")
    parser.add_argument(
        "--geometry",
        default="raw",
        choices=("raw", "cumulative"),
        help="cumulative 还原游戏视觉位置（含列容器偏移），raw 只取卡片自身 y",
    )
    parser.add_argument("--dry-run", action="store_true", help="只打印，不写文件")
    args = parser.parse_args()

    bundle_dir = os.path.join(args.game_dir, "AssetBundles")
    if not os.path.isdir(bundle_dir):
        sys.exit(f"找不到 AssetBundles：{bundle_dir}")

    chapters = {}
    for entry in sorted(os.listdir(bundle_dir)):
        if not (entry.startswith("ui_mainlineex") and entry.endswith(".unity3d")):
            continue
        print(f"读取 {entry}")
        go_name, tr, rt = load_bundle(os.path.join(bundle_dir, entry))
        for chapter, columns in walk(go_name, tr, rt, entry, args.geometry).items():
            if chapter in chapters:
                print(f"  ! 章 {chapter} 重复出现在 {entry}，保留先读到的")
                continue
            chapters[chapter] = columns
    if not chapters:
        sys.exit("没有找到任何 goChapter_* prefab")

    print("提取结果")
    layout = build(chapters)

    if args.diff:
        with open(args.diff, encoding="utf-8") as f:
            old = json.load(f)
        print(f"与 {args.diff} 比对")
        problems = diff(old, layout)
        print("[OK] 完全一致" if problems == 0 else f"[!] {problems} 处差异")

    if args.dry_run:
        print("dry-run，未写文件")
        return
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(layout, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"写入 {args.out}")


if __name__ == "__main__":
    main()
