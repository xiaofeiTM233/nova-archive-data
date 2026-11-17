# 主线线路图布局：官方实现与提取

> 结论先行：游戏**没有布局算法**。列、卡片、连线的位置全是美术在 prefab 里手摆的，
> 代码只按节点名取数据、按表里的父子关系微调连线长度。
> `assets/mainline-layout.json` 就是这份手摆结果的数字化，可用 `tools/extract_mainline_layout.py` 重新生成。

## 一、官方怎么实现的

资源：`Persistent_Store/AssetBundles/ui_mainlineex*.unity3d`，节点 `goChapter_{章号}`。
逻辑：反编译 `Game/UI/MainlineEx/ChapterLineCtrl.lua`。

| 我们的模型 | 官方对应 | 取值方式 |
|---|---|---|
| 章 | `goChapter_{n}` 根节点 | 根节点名后缀（`6`、`10`；特别篇另有 bundle） |
| 列（depth） | `Content` 下以数字命名的子节点 | `tranContent:GetChild(i)` 的顺序即列序 |
| 列时间（colTimes） | 列内 `goTimeStamp` 标签 | `StoryChapterTimeStamp[curChapter*100 + 列号].TimeStamp` |
| 卡片 | 列容器 `goGrid` 的子节点 | **节点名就是 avgId** |
| 车道（lane） | 卡片 `RectTransform.anchoredPosition.y` | 代码无 lane 概念，纯手摆 |
| 边（edges） | 卡片下 `goLeftBorder` 里预置的线段 | 父子关系来自 Story 表 `ParentStoryId`，长度按父卡右边缘微调，**角度差 >5° 则跳过不修** |
| 分支小卡（be） | 卡片下预置的 `BranchGrid_k` 槽位 | 按解锁状态排序后从 `tbBranch` 填入，位置固定 |

两个由此推出的性质：

- **ts 表是「列时间槽表」**，不是关卡时间戳；它的下标是章节号 ×100 + 列号，与任何脚本 id 无关。
- **跨列连线走的是美术摆的角度**，所以官方线路图允许「数据上相连、画面上绕开」的观感，不必合成算法。

## 二、提取成我们的布局

```bash
# 默认写 assets/mainline-layout.json
python tools/extract_mainline_layout.py

# 只比对不改文件
python tools/extract_mainline_layout.py --dry-run --diff assets/mainline-layout.json
```

依赖 `pip install UnityPy`，游戏目录取 `NOVA_GAME_DIR`，默认本机安装位置；云端不需要它，产物已入库。

转换规则：

1. 每章卡片按 prefab 顺序收齐，`y` 取卡片自身 `anchoredPosition.y`（见下面的几何档位）。
2. 主道 = 卡片最多的那一行，并列时取最靠近 `-275` 的行。
3. 步进在 86~112 之间按「让所有 (y - 主道)/步进 最接近整数」拟合（实测 ch1-6 约 91，ch9/ch10 约 101）。
4. 取整后**压缩空车道**：官方手摆常跳号（ch5、ch6 就跳过整行），压缩后车道连续。

实测该规则与既有 `assets/mainline-layout.json` **逐卡完全一致**（9 章 172 张卡，车道与列号全同）。

### 两个几何档位

`--geometry` 决定用哪种 `y`，因为 prefab 的列容器 `goGrid` 常带整体 y 偏移：

| 档位 | y 取法 | 说明 |
|---|---|---|
| `raw`（默认） | 卡片自身 `anchoredPosition.y` | 与既有布局文件一致；忽略整列偏移 |
| `cumulative` | 相对 `Content` 的累计 y（含列容器与 `goGrid` 的偏移） | 更接近游戏画面的实际位置 |

两者在 ch8–ch10 上有 31 张卡不同：那几章的列容器整体错位（最多 505px ≈ 5.5 个车道），
`raw` 会把它们拉平成同一行。换档位前先确认查看器的线路图希望「读得顺」还是「与游戏一致」。

## 三、什么时候要重跑

- 游戏新增章节或调整线路图（新版本 `ui_mainlineex*.unity3d` 更新后）。
- 上游出现新的 `goChapter_*` 而我们的布局缺章。

跑完用 `--diff` 确认差异只出现在新增章节，再提交 `assets/mainline-layout.json`。
