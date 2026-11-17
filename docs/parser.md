# 解析管线设计（对齐 `stellasora-archive` 的参考实现）

> **解析管线的唯一权威**。本仓库文档索引见 [`README.md`](./README.md)；数据包类型见 [`data-model.md`](../../nova-archive/docs/data-model.md)；
> 视觉与渲染见 [`ui-spec.md`](../../nova-archive/docs/ui-spec.md)；项目状态见 [`progress.md`](../../nova-archive/docs/progress.md)。

> 参考源码：`../reference/upstream-archive/`（`lua_lexer.py`、`lua_parser.py`、`command_ir.py`、`passes.py`）
> 结论：**用真正的 Lua 数据表解析器 + 命令 IR + 语义 passes**，替换旧 AI 的正则方案。
> 旧方案的问题（上游原话）：用正则读 Lua 命令表，导致 `SetChoiceBegin`、`SetPhoneMsg`、`SetBubble`、`SetSceneHeading` **被静默丢弃**——即分支、短信、气泡、时间地点全部丢失。
> 本设计将整条管线**移植为 TypeScript**，软件可直接吃**原始解包 Lua**，不再依赖上一个 AI 生成的 JSON。

---

## 1. 管线总览（5 段）

```
① Lua 词法         lua_lexer   源文本 → Token[]（带 SourcePos，解码转义）
② Lua 语法         lua_parser  源文本 → LuaTable（支持命名键/数组/括号键）
③ 命令 IR          command_ir  LuaTable → Command(idx, cmd, param)   ← 稳定身份
④ 语义 passes      passes      Command[] → Beat[]（含分支归属、动画帧折叠）
⑤ 派生/渲染        应用层      Beat[] → 阅读视图 / 手机视图 / 分支图 / 检索
```

对应上游：`build_story.script_commands()` = ①②③；`extract_beats()` = ④；`PageDoc`/`render_md`/`graph_layout` = ⑤。

**软件侧模块布局**：
```
src/core/parse/
├─ lua-lexer.ts        # ① 词法
├─ lua-parser.ts       # ② 语法（LuaTable = T）
├─ command-ir.ts       # ③ 命令 IR
├─ text-rules.ts       # 文本清洗 / 资源名判定 / 签名比较
└─ markup.ts           # 魔术字解析（见 §7）
src/core/passes/
├─ beats.ts            # ④ extractBeats（分支帧栈）
├─ forks.ts            # ④ 四套选项方言解析
└─ fold-animations.ts  # ④ 动画帧折叠
src/core/player/       # 解释器 + 共享播放会话（消费 Beat[]）
```

**拓扑布局不在 `core/` 里**：第 ⑤ 段（分支/线路图布局）**不落在运行时的独立布局器模块**，而是
- 布局算法在**构建期内联**于 `scripts/build-data-package.ts`——按 protobuf `story` 表算 `depth`（列）与 `lane`（车道），连同坐标常量一起烘进出 `catalog/mainline-topo.json`（算法规则见 [`data-model.md`](../../nova-archive/docs/data-model.md) §4.11）；
- 前端只把落盘的 `depth`/`lane` **换算成像素**并画线，不做分层计算（`src/features/topo/LineCanvas.tsx`，见 §8）。

> `conditions.ts`（条件标记 `marker` beat，`extractBeats` 的 `conditions` 可选项）为设计预留，**当前未实现**。

---

## 2. ① 词法层 `lua_lexer`

**为什么必须有它**：原始 Lua 里的中文是**十进制转义字节**（`\231\172\128` = 「第」的 UTF-8 三字节），且含块注释、长字符串、命名键、括号键。正则无法正确处理，必须词法化。

```ts
export type TokenKind = '{' | '}' | ',' | ';' | '=' | '[' | ']' | 'string' | 'number' | 'ident' | 'eof';
export interface SourcePos { stem?: string; offset: number; line: number; col: number }
export interface Token { kind: TokenKind; value: string | number | null; pos: SourcePos }

export function tokenize(text: string, stem?: string): Token[];
```

**必须覆盖的细节**（逐条对齐参考实现）：
- 分隔符：`{ } , ; = [ ]`；注释 `-- 行注释` 与 `--[[ 块注释 ]]`。
- 字符串：`"` / `'` 短串、`[[...]]` / `[=[...]=]` 长串。
- **转义解码**（关键）：
  - `\ddd`（1~3 位十进制，≤255）→ 单字节字符；
  - `\xNN` → 单字节；`\n \t \" \' \\` 常规；
  - `\`+换行 → 续行；未知转义 → 取字面字符（与参考实现一致）。
  - ⚠️ **`\ddd` 产出的是一串「单字节字符」，需在文本清洗阶段做 latin-1 → UTF-8 重解码**（见 §5），否则中文乱码——这正是旧方案翻车点之一。
- 数字：整数 / 小数；标识符；`return` 前缀。
- 位置信息 `SourcePos`（stem/offset/line/col）用于诊断报错。

---

## 3. ② 语法层 `lua_parser`

只解析**数据表**（不做完整 Lua）。参考实现的 `T` 类：

```ts
export class LuaTable extends Array<unknown> {
  pairs: Record<string, unknown> = {};   // 命名键 / 括号键
  pos?: SourcePos;
  get(key: string, def?: unknown): unknown;
  text(i?: number): string;              // 越界/非字符串返回 ""
}

export type LuaValue = LuaTable | string | number | boolean | null;

export function parseLua(text: string, stem?: string): LuaValue;
```

支持：
- **数组项**（`{a, b, c}`）与**命名键**（`{cmd="SetTalk", param={...}}`）；
- **括号键**（`[expr] = value`）；
- `true/false/nil`；`;` 与 `,` 均可作分隔；
- `return` 前缀（跳过）；
- 报错带位置（`expected } at <stem> line L col C`）。

---

## 4. ③ 命令 IR `command_ir`

**要点：给每条命令一个「文档序稳定 idx」作为唯一身份**。

```ts
export interface Command {
  idx: number;        // 剧本内 0 起文档序（只计带 cmd 的记录）
  cmd: string;        // "SetTalk" / "SetChoiceBegin" / ...
  param: LuaTable;    // 恒为表；标量/缺省包装为单元素表
}

export function buildCommands(recs: LuaTable): Command[];
```

**为什么需要 idx**：参考实现原用 `id(param)`（对象身份）做动画帧折叠的键，缓存重建即悬空。改成文档序 idx 后，后续 pass 用「idx 集合」表达「跳过哪些命令」，稳定可复现。软件侧同理：**分支跳转、回放定位、检索命中都用 idx**。

> `param` 一律是 `LuaTable`，安全按下标读取（越界返回 undefined），天然容忍尾部多余槽位。

---

## 5. ④ 语义 passes `passes`

### 5.1 产出：`Beat[]` + `meta`

```ts
export interface StoryMeta { recap: string; episode: string; title: string }

export type Beat =
  | { k: 'talk'; speaker: string; text: string; thought: boolean; sticker: boolean; channel: 'talk' | 'msg' }
  | { k: 'bubble'; speaker: string; text: string }
  | { k: 'choice'; kind: ForkKind; prompt: string; options: BeatOption[] }
  | { k: 'branch_open'; option: string }      // 进入某分支的第一句
  | { k: 'merge'; count: number; forks: number; silent: string[] }  // 分支合流
  | { k: 'wave'; no: string }                 // SetGroupId 分话
  | { k: 'scene'; time: string; date: string; place: string }       // SetSceneHeading
  | { k: 'marker'; kind: string; label?: string };                  // 条件标记（可选）

export interface BeatOption { title: string; desc: string; ev: string }  // ev = 跳转证据 id
export type ForkKind = 'major' | 'personality' | 'generic' | 'phone';

export interface ExtractResult { meta: StoryMeta; beats: Beat[] }

export function extractBeats(
  commands: Command[],
  resolver: SpeakerResolver,
  compiler: TextCompiler,
  opts?: { diag?: Diagnostic[]; conditions?: ConditionCatalog },
): ExtractResult;
```

### 5.2 分支归属：**帧栈（frame stack）** —— 这是核心算法

参考实现用栈把台词归到「当前选中的选项」，并推导分支开路/合流：

```ts
const FORK_DEFS = {                 // Begin 指令 → 方言
  SetMajorChoice: 'major',
  SetPersonalityChoice: 'personality',
  SetChoiceBegin: 'generic',
  SetPhoneMsgChoiceBegin: 'phone',
} as const;

// 关闭指令：按后缀识别，不关心前缀（Set/Major/Personality/PhoneMsg 通用）
const FORK_CLOSE = [
  { suffix: 'ChoiceJumpTo',   act: 'jump' },   // 设定当前分支号 param[1]
  { suffix: 'ChoiceRollover', act: 'roll' },   // 跳出：当前分支置空
  { suffix: 'ChoiceEnd',      act: 'end'  },   // 结束：出栈
] as const;
```

算法要点（逐条对齐）：
- 遇 Begin：解析选项 → 产出 `choice` beat；**四种方言一律**压入帧 `{ group, beginIdx, titles, cur:null, opened:Set }`。
  - `beginIdx` = 该组 Begin 命令在命令流中的下标。**同篇剧本里 group id 会重复**（597 篇里 56 篇有重复，
    如 `pm10301` 的 `"1"` 出现 7 次），所以分支/合流/跳转的作用域一律用 `beginIdx` 定位，`group` 只作展示。
  - ⚠️ 历史误判：早期实现写的是「phone 方言不入帧栈」，导致 `pm` 篇的选项既不可点击、也没有「分支 ▸ / 合流」提示。
    实测 340 个 phone 选项组结构与另三种方言完全一致（Begin → 若干 JumpTo → End），已统一处理。
- 遇 JumpTo：把该 group 帧的 `cur = int(param[1])`；遇 Rollover：`cur = null`。
- 遇 End：出栈；若该帧有 `opened`，记入 `pending_close`。**栈空时**结算：产出 `merge` beat（合了多少支、哪几个选项"沉默"未被走），
  `groups` / `beginIdxs` 记录参与合流的组（嵌套时内层在前）。
- 台词归属：`active()` 取**最内层 `cur != null` 的帧**；当当前分支号变化时插入 `branch_open`，并把该分支号计入 `opened`。
- group 找不到活跃帧 → 记入诊断（上游数据 Begin/End 错配，如 `CG_126_03` 用 `a_4` 的 End 关 `a_10`），指令静默丢弃但登记。
- **JumpTo 是"分支内容的标签"，不是"分支开始"**：顺序流到第一个 JumpTo（分支 1 的标记）→ 打印分支 1 内容 → 到第二个 JumpTo 时因
  `cur` 已切换而跳过分支 2 → … → End。因此跳转序号 `param[1]` 是 **1 基**，而 UI 回调传的 `optionIndex` 是 **0 基**，
  解释器必须自行 `+1`（见 §13）。

### 5.3 `fork_options`：四套选项方言

| 方言 | 来源指令 | 选项抽取 | 提示语 |
|---|---|---|---|
| `major` | `SetMajorChoice` | 每个 `AvgChoice_` 预置块之间为一项：`[标题, 描述?, 路线标记?, …, 跳转EvId]`；**EvId = 标题后的第一个 `E*\|\|C*` 串**，用于关联 `StoryCondition`/`ActivityStoryEvidence` 判断通向哪关 | 反向找含 `？/?` 且非预置的串（实测 19 条里 14 条在 `param[25]`） |
| `phone` | `SetPhoneMsgChoiceBegin` | `param[1..3]` 三项（`compiler.compile(slot(i), slot(i+3))`） | 无 |
| `generic` | `SetChoiceBegin` | 选项文案取自**列 3 / 10 / 12 / 13** 的第 i 项 | 无（见下） |
| `personality` | `SetPersonalityChoice` | 三项 `param[2..4]`，问句在 `param[8]`（27 条里 21 条带 `？`） | `slot(8)` |

> **`generic` 没有提示语槽位**：全库 527 条 `SetChoiceBegin` 逐槽统计——`p[1]/[4]/[5]/[8]/[9]/[11]` 恒空、
> `p[6]/p[7]` 是固定串（`"a"` / `"002"`）、`p[2]/p[10]/p[13]` 数组恒空；有文本的只有 `p[3]`（选项列，539 项）
> 与 `p[12]`（同一组选项的第二列）。问句直接写在选项标题里（539 项中 136 项带问号）。
> 旧实现取 `slot(param,9)` 得到空串——这不是 bug，是**该方言本来就没有提示语**，现已显式返回 `''` 并注明依据。

> 注意：不同方言的 param 布局不同，**必须按方言分别取位**，不能统一按下标。

### 5.4 `fold_animations`：折叠动画帧（去重）

淡化动画会产生同一句话的多个帧，不应显示成多句。参考实现：
- 收集 `SetTalk`/`SetPhoneMsg` 的命令，标记「是否入日志」（文本是否以 `NONLOG` 前缀开头）与**多语言/性别签名**（用 `_sig` 归一化后的文本元组）；
- 对每段连续的「非入日志帧」run：取最后一个非空帧，向其前后走**动画链**（`_related` 比较相邻帧签名）寻找「已入日志且签名相同」的孪生帧：
  - 找到 → 该 run 全部跳过（日志里已有）；
  - 未找到 → 跳过整 run，但**保留最后状态帧**（`skip.discard(last)`）。
- 结果是一组要跳过的 `idx`。

### 5.4.1 篇目 id 的大小写来自游戏文件名

解包文件名的还原有两套来源：`HashName.lst`（5107 条，**全小写**）与 LuaS 头部 debug source 串。
清单还原出来的 208 篇因此丢了大小写（`bbm00_01`），而 hash 命名的新剧本按源路径还原、保留原名（`BBm00_01`），
一个包里混出两种写法。构建流水线在合并 config 全集后增加一步「按源路径归一文件名」，
让包内 id 与游戏剧本文件名逐字符一致；`HashName.lst` 只用于「这个 hash 是谁」的判定，不再当作最终名字。

### 5.5 文本变体槽位 `textVariantSlots`（文本语言 × 语音语言 × 性别）

一条台词有四个文本槽位（中文女 / 中文男 / 日文女 / 日文男）——**是布局，不是四份副本**：
实测 98.9% 的台词只填了中文女版，1.1% 多填一版（日配字幕 / 男主演台词），没有三或四版都填的行。
游戏按 `ProcAvgTextContentFallback`（`utils.lua`，入参 `sTextLan` / `sVoLan` / `bIsMale`）挑一个非空槽位：

```ts
// SetBubble 取 2/5/8/9；其余（SetTalk/SetPhoneMsg）取 2/6/7/8
const [cnF, cnM, jpF, jpM] = textVariantSlots(cmd).map(i => param[i]);
text = pickVariant([cnF, cnM, jpF, jpM], prefs); // prefs = { textLang, voiceLang, male }
```

- 早期实现取「第一个非空槽位」，等于永远取中文女版 —— 男主台词与日配版字幕整段丢失
  （`STm10001_03` 的「我们都是女孩子 / 您可是男孩子」就是这个坑）。
- 语音语言决定字幕版本：中配与日配的字幕是两版不同译文（本包 683 句不同）。
- 构建期**去重**：与中文女版完全同文的变体槽位清空（空串 = 回退语义），
  取词结果不变、包内不存重复句子，数量记进 `TEXT_VARIANT_DEDUPED` 诊断（info 级）。
- 选项列同样有四套：`SetChoiceBegin` 的 `param[3]/[10]/[12]/[13]`、
  `SetPersonalityChoice` 的男主三项 `param[10..12]`（三项全非空才整体切换）。

### 5.6 其它逐条细节

- `SetTalk` 文本若是**裸资源名**（`ep_*`/`BG_*` 或以资源名规则匹配）→ 是立绘占位符，**丢弃**；
- `SetPhoneMsg` 文本若是资源名 → 是**贴纸/表情消息，属于真实内容**，标 `sticker: true` 保留；
- `thought = (talkType === '2' && cmd === 'SetTalk')`（type 2 只在「说的台词」里表示内心独白；短信里 type 2 是玩家发出的消息）；
- `channel = cmd === 'SetPhoneMsg' ? 'msg' : 'talk'`（供阅读视图 vs 手机视图分流）；
- `SetGroupId` → `{k:'wave', no}`（心链分话/委托分段）；
- `SetSceneHeading` → 固定 5 槽 `[时刻, 月, 日, 区域, 地点]` → `{k:'scene', time, date, place}`；
- `SetIntro` → 写入 `meta.recap/episode/title`（**不产出 beat**）。

---

## 6. 转义字节与文本清洗（务必实现）

原始 Lua 里中文是 `\ddd` 十进制 UTF-8 字节。词法层把它还原成一串 U+0000–U+00FF 的单字节字符，**必须再做一次 latin-1 → UTF-8 重解码**：

```ts
function decodeBytes(s: string): string {
  return new TextDecoder('utf-8').decode(Uint8Array.from([...s].map(c => c.charCodeAt(0))));
}
```

清洗规则（对应 `text_rules.clean_text`）：去 `==RT==`（换行）/`==W==`（停顿）/`<size=N>` 等引擎标记、处理 `==PLAYER_NAME==` 占位、裁剪首尾空白。**这一步必须先于 beats 抽取**。

---

## 7. 魔术字 / 占位符解析（标记全集）

> 596 篇剧本全量扫描得到的标记全集（实现：`src/core/parse/markup.ts`，渲染：`src/core/ui/primitives/markup-text.tsx`）。
> 字号/颜色的视觉取值见 [`ui-spec.md`](../../nova-archive/docs/ui-spec.md)。

| 标记 | 出现次数 | 处理 |
|---|---|---|
| `==W==` | 15200 | 打字停顿标记，全文模式忽略 |
| `==RT==` | 3683 | 换行 |
| `<r=注音>本体</r>` | 3043 对 | **Ruby 注音**渲染（见 §7.2） |
| `==PLAYER_NAME==` | 682 | 主角名占位符：设置页可配置，默认取数据包 `speakers.player.defaultName` |
| `==Off==` | 338 | 演出标记，忽略 |
| `<size=30..70>` | 千余 | 字号（Unity px 折半收敛到 12-30px） |
| `<align=left/right>` | 492 | 块级对齐 |
| `==SEX1..21==` | ~330 | **行内性别代词占位符**（见 §7.1） |
| `<color=…>` | ~600 | 颜色 |
| `==B== ==P== ==A1== ==A2== ==A4==` | 少量 | 演出/锚点标记，忽略 |
| `<alpha=#x>` | ~180 | 渐隐动画状态，剥离标签保留内容 |
| `<br>` `<margin>` `<b>` `<i>` | 少量 | 换行 / 透明包裹 |
| `_NOT_IN_LOG_` 帧前缀 | 少量 | 非入日志帧（动画帧折叠用，见 §5.4） |

- 解析产物为节点树（text/br/ruby/size/color/align/ph），渲染与纯文本（`plainOfRaw`）共用。
- beats 层保留**原始标记文本**，资源名/空句判定用 `bareText`（剥离后判空）。

### 7.1 `==SEXn==` 是代词，不是分段变体

曾按「前后分段变体 + 段选」实现，**语义是错的**，已废弃。正确语义：

- 行内性别代词占位符，词表来自 preset 的 `AvgUIText.lua` SEX 表，每条为 `{女主词[], 男主词[]}`——
  `==SEX1==`→她/他、`==SEX2==`→姐姐/哥哥、`==SEX3==`→大姐姐/大哥哥……
- 构建期由 `scripts/build-data-package.ts` 解析该表产出 `sex-words.json`（manifest `capabilities.sexWords` / `paths.sexWords`）。
- markup 层解析为代词节点；设置页以「主角性别（女/男）」取词。
- 数据包缺词表或编号未知时回退「TA」。

### 7.2 `<r=注音>…</r>` 是位置型魔术字

`<r=...>` 不是 HTML 标签，是**位置型魔术字**：

- 注音从标记自身位置居中上浮，**不包裹、不抓取周围字**，不影响下方排版（不撑行高/字距）。
- 空体 `<r=x></r>` 是纯锚点：以 `.ss-ruby-empty`（`height: 1lh; vertical-align: bottom`）悬浮于行顶——
  早期的「0 高 inline-block 从基线上浮」会盖住字身，是「注音歪了」的根因。
- 渲染端补空体注音 token 前，播放模式会整条丢失该句。

---

## 8. ⑤ 分支拓扑布局 `graph_layout`

参考实现把 DAG 布局做成**纯函数**（`layout(nodes) → {nodes[{col,lane,x,y}], edges, columns, width, height, roots}`），坐标随数据一起落盘，便于校验与免运行期计算。

**本项目同法，但布局算在构建期，不在运行时**：
- `scripts/build-data-package.ts` 从 protobuf `story` 表推出 `depth`（列）与 `lane`（车道）并烘进出 `catalog/mainline-topo.json`——列规则与 7 步车道算法见 [`data-model.md`](../../nova-archive/docs/data-model.md) §4.11；
- 前端 `src/features/topo/LineCanvas.tsx` 只做**像素换算**：常量 `COL_W=236 / COL_H 行距 ROW_H=75 / CARD_W=160 / CARD_H=58 / PAD / TOP_H`（L9-14），节点坐标即 `x = PAD + depth*COL_W`、`y = TOP_H + PAD + lane*ROW_H`，再由 SVG 画连线（相邻列斜线、跨列水平出走+45°折入、端点圆珠）。

> 没有运行时通用布局器，也不引入 React Flow——移植时改用自绘 SVG 画布（`features/topo/`），
> 纯函数布局的「坐标随数据落盘」优点由 `mainline-topo.json` 直接保留；单篇分支页 `/branch` 已按需求移除。

---

## 9. 诊断（Diagnostic）

对齐参考实现的机器可读登记，导入时向用户呈现：
- `choice_frame_anomalies`：关闭指令的 group 无活跃帧（Begin/End 错配）；
- `speaker_prefix_fallbacks`：说话人预置表查不到、按前缀兜底；
- `unknown_command`：指令字典未收录；
- `param_missing`：关键参数缺失。
> 原则：**只记录、不改变行为**；指令静默丢弃也要登记。

---

## 10. 与旧 AI 方案的差异（对照表）

| 项 | 旧方案（正则 + 预导出 JSON） | 本方案（对齐参考实现） |
|---|---|---|
| 读 Lua | 正则抓取 | 真正的词法 + 语法解析 |
| 中文转义 | 直接读，易乱码 | `\ddd` 解码 + latin-1→UTF-8 |
| `SetChoiceBegin/SetPhoneMsg/SetBubble/SetSceneHeading` | **静默丢弃** | 完整解析为 beat |
| 分支归属 | 无 | 帧栈 + `branch_open`/`merge` |
| 动画帧重复台词 | 会重复 | `foldAnimations` 折叠 |
| 命令身份 | 无 / 不稳定 | 文档序稳定 `idx` |
| 选项方言 | 无 | major/personality/generic/phone 四套 |
| 诊断 | 无 | `Diagnostic[]` 机器可读 |
| 数据来源 | 只能吃它自己导的 JSON | **直接吃原始解包 Lua**，也吃 JSON |

---

## 11. 落地顺序（Phase 1 内）

1. `lua-lexer` → `lua-parser` → 用工作区里的 `config/*.lua` 对拍（含转义中文用例）。
2. `command-ir` → `text-rules`（清洗 + 解码 + 资源名判定）。
3. `forks` → `fold-animations` → `beats`（对拍 `pm10301` 的分支与 `stm01_01` 的 talk 序列）。
4. 拓扑布局：~~`graph/layout` 纯函数 + 单测~~ → **实际以构建期内联算法完成**（`build-data-package.ts` 的 depth/lane 计算，见 §8）。
5. 接入阅读器 / 手机视图 / 检索（消费 `Beat[]`）。

---

## 12. 实现落点对照

| 本文小节 | 代码 |
|---|---|
| §2 词法 / §3 语法 | `src/core/parse/lua-lexer.ts` / `lua-parser.ts` |
| §4 命令 IR | `src/core/parse/command-ir.ts` |
| §5 passes（帧栈 / 方言 / 折叠） | `src/core/passes/beats.ts` / `forks.ts` / `fold-animations.ts` |
| §6 文本清洗 | `src/core/parse/text-rules.ts` |
| §7 魔术字 | `src/core/parse/markup.ts` + `src/core/ui/primitives/markup-text.tsx` |
| §8 拓扑布局 | `scripts/build-data-package.ts`（构建期 depth/lane）+ `src/features/topo/LineCanvas.tsx`（像素换算 + SVG 连线） |
| 解释器（Beats 消费端） | `src/core/player/interpreter.ts` / `session.ts` |
| 数据包侧解析 | `scripts/build-data-package.ts` |

> 注：`parser.md §4.4` 的 `Beat[]` 类型定义以 [`data-model.md`](../../nova-archive/docs/data-model.md) §4.4 为准；`conditions.ts`（条件标记）为可选项，**未实现**。
