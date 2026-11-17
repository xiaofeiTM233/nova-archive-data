# 计划：管线全 TypeScript 化 + 云上构建

> 状态：**已执行**（决策见 §7）。
>
> 完成情况：阶段 A（表读取层与等价门禁）、B（稀疏取数）、C（流水线 TS 化）、D（数据包回归对比）、E（Vercel 部署配置）均已落地并验证；阶段 E 提交时未新增 `src/serve/handler.ts`，因为静态分发不需要运行时处理函数。

> 目标读者：改 `scripts/` `src/parse/` 的人。
> 关联：[`parser.md`](./parser.md)（解析唯一权威）、[`../nova-archive/docs/data-model.md`](../../nova-archive/docs/data-model.md)（产物契约）。

---

## 0. 目标与不变量

**目标**

1. 业务代码 **100% TypeScript**：删除 Python（arcx 解包）与 Java（unluac）作为**管线**依赖。
2. **两种取数模式并存**：
   - `remote`（云/CI）：`MakoStar/ss-lua` 明文 Lua + `MakoStar/ss-data` JSON 表
   - `local`（本机）：本机游戏目录的 `.arcx` → **TS 解包器** → `.bytes` 表 + （Lua 仍取 ss-lua，见 §7 决策 2）
3. 一条命令从零到数据包：`npm run pipeline`。
4. 构建跑在 **Vercel Build**，产物静态分发。

**不变量（改动不得破坏）**

- 产物目录结构与 `manifest.json` 契约不变（查看器零改动）；本期只做 CN。
- `src/shared/*` 与 `nova-archive/src/core/*` 字节级一致（`npm run check:sync` 必须通过）。
- 仓库不含任何游戏数据：产物只落 `work/`、`public/data/`（均 gitignore）。
- 解析质量不退化：命令流条数、分支、说话人、线路图节点数不得下降。

**「全 TS」的边界**：解析、构建、服务、取数、解包、部署逻辑全部 `.ts`；`package.json`、`vercel.json`、Actions 的 YAML 属于平台配置。

---

## 1. 现状盘点

| 现步骤 | 实现 | 依赖 | 目标 |
|---|---|---|---|
| 1 解包 arcx | `tools/unpack.py` → `tools/ss_unpack_arcx.py`（98 行） | Python + `lz4` | **TS 重写**（`src/parse/arcx.ts`），本地模式用 |
| 2 hash 文件名还原 | `build-pipeline.mjs` 内联 | 字节码 source 串 | **删除**（remote 模式不需要；local 模式只解表） |
| 3 config 全集合并 + 大小写归一 | `build-pipeline.mjs` 内联 | fs | **删除** |
| 4 LuaS→5.3 重编码 | `work/_luas-reencode.cjs` | 源码**已丢失** | **删除** |
| 5 unluac 反编译 | `java -jar unluac.jar` ×660 | JVM | **删除**（Lua 改取 ss-lua） |
| 6 数据包构建 | `scripts/build-data-package.ts` | `.bytes` + Lua | **保留，表读取层同时支持 `.bytes` 与 JSON** |
| 7 验收 | `build-pipeline.mjs` 内联 | fs | 保留，TS 重写 |
| 8 部署 | `--deploy` | fs | 保留，扩为 Vercel 静态 |

**关键发现**：`build-data-package.ts` 只消费 **3 张表**（`story` / `chat` / `storychapter`）+ 活动表 + `--lang` 文本表；其余全部来自 Lua。

---

## 2. 目标架构

```
【remote 模式】（CI / Vercel）
  ss-lua  ──sparse clone──┐
                          ├─→ work/sources ──→ src/data/tables.ts ──┐
  ss-data ──sparse clone──┘        (JSON)                          ├─→ build-data-package.ts ──→ pkg
【local 模式】（本机）                                              │
  <GAME_DIR>/*.arcx ──src/parse/arcx.ts (TS)──→ work/unpacked2 ────┘
                                                  (.bytes)
                                                   ▲
                                        ss-lua（Lua 仍取明文）
```

**取数开关**：`--source remote|local`（默认 `auto`：有 `NOVA_GAME_DIR` 走 local，否则 remote）。

目录（新增 `+`）：

```
src/parse/arcx.ts         +  arcx 解包（XXTEA + XOR + LZ4 block，纯 TS，零原生依赖）
src/data/tables.ts        +  表读取层：按字段名，自动识别 .bytes / .json
src/serve/handler.ts      +  静态包 HTTP handler（Vercel Function / Worker 共用）
scripts/fetch-sources.ts  +  sparse clone 取数（幂等增量，跟 main 并记录 sha）
scripts/build-pipeline.ts +  TS 流水线（替换 .mjs）
scripts/serve-data.ts     +  TS 本地服务（替换 .mjs）
scripts/verify-tables.ts  +  表等价性门禁
scripts/build-data-package.ts   改：表访问走 tables.ts
src/parse/activity-themes.ts    改：读 JSON 按名；local 模式仍走 .bytes
tools/*.py                      删（arcx.ts 取代）
work/_luas-reencode.cjs         删
work/unluac.jar                 删（work/ 已 gitignore）
```

---

## 3. 阶段划分

每阶段结束都有**机器可判的门禁**，不通过不进入下一阶段。

### 阶段 A：表读取层 `src/data/tables.ts`（含 `.bytes` 兼容）

**为什么必须先做**：`build-data-package.ts` 按 field 号取值，还带一套 `NEW_SCHEMA`（2026-10-21 字段左移）自适应。JSON **省略默认值、键序 ≠ field 号**（实测 Chat 行键序到 `RewardQty1`，但 field 号到 f12、跳过 f5/f8），按位置映射必错。改按名取值后，这套版本脆弱性永久消失，同时 `.bytes` 与 JSON 共用一个 API。

**任务**

1. 类型（只列真实消费字段）：
   ```ts
   export interface StoryRow {
     Id: number; StoryId: string; Chapter: number; Index: string; Title: string; Desc: string
     TrialBuild?: number; ConditionId?: string; IsBattle?: boolean
     ParentStoryId?: string[]; FloorId?: number[]; PreviewMonsterGroupId?: number
     Recommend?: string; Aim?: string
   }
   export interface ChatRow {
     Id: number; AddressBookId: number; AVGId: string; AVGGroupId: string
     PreChatId?: number; Priority?: number; TriggerType?: number
     TriggerCond?: number; TriggerCondParam?: string; Reward1?: number; RewardQty1?: number
   }
   export interface StoryChapterRow { Id: number; Chapter: number; Icon?: string; Banner?: string; /* 按实际消费补 */ }
   ```
2. loader 自动识别两种来源：
   ```ts
   export function loadStoryTable(dir: string): StoryRow[] | null      // dir 内含 story.json 或 story.bytes
   export function loadChatTable(dir: string): ChatRow[] | null
   export function loadStoryChapterTable(dir: string): StoryChapterRow[] | null
   export function loadActivityTables(dir: string): ActivityTables | null
   export function loadLanguageTables(dir: string): Map<string, Record<string, string>>
   ```
   - 文件定位大小写不敏感；`.bytes` 走现有 `parseTableBytes` + 字段号→名映射表（每表一份 `FIELD_MAP`）
   - JSON 缺省字段显式填默认（`IsBattle: false`、`*: []`），避免 `undefined` 语义漂移
   - 表缺失 → `null` + `diagnostics` warn（保持降级行为）
3. 改 `build-data-package.ts`：`decodeStoryTable`/`decodeChatTable`/storychapter 内联块 → loader；`buildMainlineTopo` 的 `F` 映射与 `NEW_SCHEMA` 判定**删除**，改 `row.Chapter` / `row.IsBattle` / `row.ParentStoryId`；`tsIdOf` 的新旧 schema 分支按 `parser.md` 的 ch10 B/C 线语义重写（行为不变）。
4. 改 `src/parse/activity-themes.ts`：JSON 模式按名读；`.bytes` 模式保留扫哈希 `.bin`。

**验收门 A**（`scripts/verify-tables.ts`）

- JSON 与本地 `.bytes` 行级对比 → `work/table-diff.json`：story 219 行、chat 570 行、storychapter 11 行、活动表（条数 ≥ 现状）全等
- 不等 → 打印行号/字段/两侧值并非零退出

### 阶段 B：TS 解包器 `src/parse/arcx.ts`（local 模式）

算法三件套（`tools/ss_unpack_arcx.py` 的 98 行）：

| 组件 | 实现要点 |
|---|---|
| XOR | 密钥 `&^^%#$#_$!@![]<_>?GHBFR_7481SDR_`，按字节循环 |
| XXTEA | 16 字节 key，`rounds = 6 + 52/n`；末 4 字节为原始长度 |
| LZ4 block | 手写解码（~60 行）：token 高低 4 位 + literal/match 拷贝，支持重叠复制 |
| MD5 种子 | **无需实现**：`XXTEA_KEY = md5(<0xFE01 LE>)` 是常量 `[0x67a421a9,0x39dfd7c7,0x9c90606e,0xd25b2231]`，硬编码 + 注释 |

要求：随机访问解单条目（只解 `bin/story.bytes`、`bin/chat.bytes`、`bin/storychapter.bytes`、`bin/*activity*`、`language/zh_cn/*`），**不整包解 94MB**。

**验收门 B**：对同一对 arcx，`arcx.ts` 与（归档的）Python 输出**逐字节一致**（抽样 20 个条目 + 3 张表全量）。此项一次性验证后 Python 即可删除。

### 阶段 C：取数脚本 `scripts/fetch-sources.ts`

```ts
const SOURCES = [
  { repo: 'https://github.com/MakoStar/ss-lua',  dir: 'ss-lua',
    paths: ['Lua/Game/UI/Avg/_cn/Config', 'Lua/Game/UI/Avg/_cn/Preset'] },
  { repo: 'https://github.com/MakoStar/ss-data', dir: 'ss-data',
    paths: ['CN/bin', 'CN/language/zh_CN'] },
] as const
```

- 首次：`git clone --filter=blob:none --sparse --depth 1` + `git sparse-checkout set <paths>`
- 已有：`git fetch --depth 1 origin main` + `git reset --hard FETCH_HEAD`（幂等增量）
- **始终跟 main**：成功后把两仓库实际 `HEAD` sha 写入 `work/sources/manifest.json`，并作为 `sourceShas` 写进数据包 `manifest.json`（便于回溯）
- `--offline` 复用现有目录；`--source local` 跳过、只解 arcx

**验收门 C**：`Config` 恰 657 个 `.lua`、`Preset` 3 个、`ss-data/CN/bin/Story.json` 存在；远模式总下载 < 100MB。

### 阶段 D：流水线 TS 化

`scripts/build-pipeline.ts`（删除 `.mjs`）：

```
步骤 1 取数      fetch-sources（remote）或 arcx 解包（local）
步骤 2 构建      调用 build-data-package 导出的 main()
步骤 3 验收      包结构/篇数/命令数/manifest 断言
步骤 4 部署      --deploy <dir>（Vercel 用 public/data）
```

- 保留现有防坑措施：`rmDirSafe` 删后断言、双包检测、BOM 检测
- `scripts/serve-data.ts`：Node `http`，CORS + 目录穿越防护；纯 handler 抽到 `src/serve/handler.ts`
- `package.json`：`pipeline` / `serve:data` 指向 `.ts`（tsx）
- `build-data-package.ts` 的 `isLuasBytes`/`extractIntroFromLuas` 保留为可选兼容路径
- 文档：`README.md`、`parser.md`、`parser-universal.md` 增加「已切换第三方源；旧字节码链仅存档」；`docs/README.md` 登记本文

**验收门 D**：`npm run typecheck` 通过；干净 `work/` 下 `npm run pipeline` 一条命令出包；`check:sync` 通过。

### 阶段 E：回归对比

用现有 `work/pkg-full` 作基线，新管线重建后逐文件对比 → `work/regression-report.md`：

| 指标 | 基线 | 通过标准 |
|---|---|---|
| stories 篇数 | 208 | ≥ 208 |
| 命令流总条数 | 88775 | ≥ 88775 |
| 每篇 `commands`/`beats`/`forks` | — | 完全一致 |
| `speakers/contacts/sex-words.json` | — | 完全一致 |
| `catalog/mainline-topo.json` 节点/边 | — | 完全一致 |
| `text/zh-CN/*.json` 键集 | 170 文件 | 键集 ⊇ 基线 |
| `manifest.json` | — | 结构一致 + 新增 `sourceShas` |

**允许差异**：上游比本地新导致的新增章节/文本键，必须逐条列出并人工确认。

### 阶段 F：Vercel 部署

- `vercel.json`：`buildCommand = "npm run pipeline -- --deploy public/data"`，`outputDirectory = "public"`
- `.gitignore` 加 `public/data`
- Cron + Deploy Hook 触发重建（跟 main 自动更新）
- 更新频繁时改为推 **Vercel Blob**，`/data` 边缘函数回源（避免每次部署带 100MB）
- 构建环境需 `git`（Vercel Build 提供）与 `NOVA_GAME_DIR` **不设置**（自动走 remote）

**验收门 F**：`GET /data/manifest.json`、`/data/stories/<id>.json`、`/data/text/zh-CN/achievement.json` 均 200 且 CORS 正确；包总大小与本地一致。

---

## 4. 风险与回退

| 风险 | 影响 | 缓解 |
|---|---|---|
| ss-data schema 变更 | 线路图/联系人错位 | 阶段 A 门禁先跑；`tables.ts` 按名取值天然抗移位 |
| ss-lua 反编译产物与 unluac 语义差异 | 命令参数解析失败 | 阶段 E 逐篇对比，`PARSE_FAILED` 必须 0；已实测仅字符串转义风格不同 |
| 跟 main 引入坏数据 | 产物不可用 | 记录 `sourceShas` + 产物保留上一版本；可回滚到旧 sha 重建 |
| local 模式 Lua 仍依赖 ss-lua（本地游戏若更新更快） | 章节缺新篇 | 见 §7 决策 2 的降级路径 |
| sparse clone 限流/超时 | 构建失败 | 缓存 `work/sources`；`--offline` 复用 |
| JSON 省略默认值 | 分支判定偏差 | loader 显式补默认 + 单测 + 阶段 E 对比分支数 |

**回退预案**：阶段 A~E 任一门禁不通过 → 新链以 `pipeline:ts` 并存，`.mjs` 旧链为默认，直至验证通过。

---

## 5. 交付物清单

| 类型 | 文件 |
|---|---|
| 新增 | `src/parse/arcx.ts`、`src/data/tables.ts`、`src/serve/handler.ts`、`scripts/fetch-sources.ts`、`scripts/build-pipeline.ts`、`scripts/serve-data.ts`、`scripts/verify-tables.ts`、`docs/plan-typescript.md`、`vercel.json` |
| 修改 | `scripts/build-data-package.ts`、`src/parse/activity-themes.ts`、`package.json`、`.gitignore`、`README.md`、`docs/README.md`、`docs/parser.md` |
| 删除 | `scripts/build-pipeline.mjs`、`scripts/serve-data.mjs`、`tools/unpack.py`、`tools/ss_unpack_arcx.py` |

---

## 6. 执行顺序（含门禁）

```
A 表层+等价门禁 ──→ B TS解包器+与Python一致 ──→ C fetch-sources ──→ D 流水线TS化
                                                                      │
                                                        E 回归对比 ────┘
                                                              │
                                                     F Vercel 部署
```

A 与 B 可并行（互不依赖）；C 依赖 B 完成（local 分支）；D 依赖 A+C；E 依赖 D；F 依赖 E。

---

## 7. 已决策

| # | 决策 | 结论 |
|---|---|---|
| 1 | 部署平台 | **Vercel Build 构建 + 静态分发** |
| 2 | `.bytes` 读取路径 | **保留**——保留本机从游戏目录取数构建的能力。为此把 `ss_unpack_arcx.py` 移植成 `src/parse/arcx.ts`，本地模式同样零 Python；`table-bytes.ts` 与 `tables.ts` 的 `.bytes` 分支长期保留 |
| 3 | 版本策略 | **始终跟 main**，但把实际 `HEAD` sha 记入 `work/sources/manifest.json` 与产物 `manifest.json` 的 `sourceShas`，可回溯、可按 sha 重建 |
| 4 | 多语言 | **本期只做 CN**，`EN/JP/KR/TW` 只登记为后续扩展点，不改 manifest 契约 |

### 决策 2 的遗留问题（执行前需确认）

本地模式里 **Lua 仍需反编译**：`lua.arcx` 里是 LuaS 字节码，纯 TS 没有可用的 5.3 反编译器（`unluac` 是 Java，移植成本极高）。三条路：

- **2a（计划采用）**：本地模式 = 本机 arcx 出 **表**（`.bytes`）+ ss-lua 出 **Lua 明文**。零 Java、零 Python，代价是本地游戏版本若新于 ss-lua，新章节会缺。
- **2b**：保留 Java 链作为 `legacy/` 可选脚本（不参与 `pipeline`），仅在 ss-lua 落后时手动补。
- **2c**：移植 Lua 5.3 字节码反编译器到 TS（估计 2000+ 行，不建议）。

若接受 2a，计划即可开工；若要 2b，我会把现有 unluac 调用迁到 `legacy/decompile-java.ts` 并保留文档。
