# 数值表 `.bytes` 解包器解析与正确性验证报告

> 状态：已归档。通用 `.bytes` 解析器已上线，接手记录见 [`./parser-universal.md`](./parser-universal.md)；本文只留作旧解析器的正确性论证。

> 对象：`scripts/build-data-package.ts` 的 `pbReadVarint` / `parseTableBytes`（`scripts/build-data-package.ts:262`、`scripts/build-data-package.ts:275`）
> 验证数据：`E:\文档\WorkBuddy\2026-10-07-00-56-19\unpacked\data\bin\`（369 张 `.bytes` 表）
> 验证日期：2026-10-24　验证脚本：`verify-tmp/_parse-check.ts`、`verify-tmp/_final2.ts`、`verify-tmp/_cross-check.ts`

---

## 1. 结论（TL;DR）

**对仓库内使用的四张表（story / chat / storychapter / storychaptertimestamp），解析器完全正确。**

| 验证项 | 结果 |
|---|---|
| story.bytes | ✅ 196 行，与头部声明一致，与文档 §2.5 口径一致 |
| chat.bytes | ✅ 498 行，与头部声明一致 |
| storychapter.bytes | ✅ 10 行精确消费到 EOF（文档未给行数口径） |
| storychaptertimestamp.bytes | ✅ 141 行精确消费到 EOF |
| 全部行 key == f1 | ✅ 0 行 mismatch |
| f15 拓扑边统计 | ✅ 185 次出现 / 9 行多值，与文档逐字吻合 |
| 行 0 内容抽查 | ✅ `f1=100, f2="BAm01_05", f9="C01_05", f15="STm01_05"`，独立逐 tag 解码一致 |

**对全库 369 张表，解析器覆盖其中 324 张（A-key 布局）**；其余 45 张属于另外三种头部/行布局变体（见 §4），解析器会正确地抛错拒绝——这符合它的设计定位（只服务四张已知表，宁抛错不错解）。

---

## 2. 解析器是怎么写的

### 2.1 表文件布局（布局 A，即解析器实现的那一种）

```
偏移  类型  内容
0    u32   magic = 0x00039354        （小端）
4    u16   版本串长
6    ...   版本串 "0.1.0.2"          （latin1）
13   u8    标志 1                     （两表均 1）
14   u8    标志 1
15   u32   行数                       （小端）
19   ...   行区，逐行背靠背无分隔：
       u32  key        行主键
       u16  行消息字节数
       ...  protobuf 行消息（标准 tag = field<<3 | wireType）
```

### 2.2 核心代码路径

- **`pbReadVarint(buf, p)`**（`scripts/build-data-package.ts:262-272`）：标准 protobuf varint，`BigInt` 累移 7 位直到最高位为 0；超 63 位抛 `varint 超长`。返回 `[value, nextPos]`。
- **`parseTableBytes(buf, label)`**（`scripts/build-data-package.ts:275-322`）：
  1. 校验 `buf.length >= 19` 且 magic 为 `0x00039354`（小端 `readUInt32LE(0)`）；
  2. 读版本串（`readUInt16LE(4)` + latin1）与行数（`readUInt32LE(15)`）；
  3. 从偏移 19 起循环：`[u32 key][u16 len][protobuf 消息]`；
  4. 行内逐 tag 解析，支持全部四种 wire type：0=varint、1=64bit（8 字节原样截取）、2=length-delim（变长，原样截取 Buffer）、5=32bit（4 字节）；
  5. 五道防御性校验，任一不过立即抛错：
     - 行头截断（`p + 6 > buf.length`）
     - 行消息越界（`end > buf.length`）
     - field 号为 0
     - 字段长度越界 / 未知 wire type（3、4、6、7 即组的 start/end 均拒绝）
     - 行消息未对齐（`q !== end`）
  6. 终检：实际行数必须等于头部声明的行数。
- 返回 `{ version, rows: [{ key, fields: [{ f, w, v }] }] }`，`v` 按类型为 number 或 Buffer。
- 消费方：`decodeStoryTable`（`scripts/build-data-package.ts:340`）、`decodeChatTable`（`scripts/build-data-package.ts:368`）、`buildMainlineTopo` 内的 storychapter 表（`scripts/build-data-package.ts:441`）。

### 2.3 设计要点（为什么这样写是对的）

1. **标准线格式顺序读取，无任何正则/锚点扫描**（`docs/data-model.md:86` 明令禁止）——旧锚点法把 story 表解成 188 行且第 5 行起 id 错位，正确为 196 行；本解析器实测 196 行，修复了该 bug。
2. **fail-fast 而非容错**：行数不符、key 不一致、消息未对齐一律抛错进 diagnostics（`STORY_KEY_MISMATCH` 等），不会静默产出错位数据。
3. **字段语义外置**：解析器只做线格式解码，field 号 → 业务含义的映射放在消费方（story f2=StoryId、f15=ParentStoryId；chat f2=AddressBookId、f3=AVGId），换表不用改解析器。
4. **key 一致性自校验**：story 表用 `rec[1] !== key` 逐行核对（`scripts/build-data-package.ts:354`），实测 196 行全部一致。

---

## 3. 正确性验证方法与证据

验证脚本（`verify-tmp/`）用独立实现的同规格解析器 + 逐 tag 手工解码做交叉验证：

1. **目标四表**：`_parse-check.ts` 对四张表逐一精确解析到 EOF，行数与头部声明一致，`key == f1` 全部通过。
2. **独立交叉解码**：`_cross-check.ts` 不复用 `parseTableBytes`，自己重解 story.bytes：
   - 行数 196 与头一致；
   - 行 0 逐 tag 解出 `f1=100, f2="BAm01_05", f4=1, f5="Story.100.4", f9="C01_05", f11=1, f15="STm01_05", f14=[{"Tid":2,"Qty":30}]`——与解析器输出和文档字段语义完全对齐；
   - f15 全表统计 185 次出现、9 行多值，与 `docs/data-model.md:116` 记载逐字吻合。
3. **全库泛化扫描**：`_final2.ts` 对 369 张表按四种布局分类（见下节）。

---

## 4. 限定范围与已知边界（重要）

全库 369 张表实测存在**四种行布局**，`parseTableBytes` 只实现了第一种：

| 布局 | 行结构 | 表数量 | 例子 |
|---|---|---|---|
| **A-key**（解析器实现的） | `[u32 key][u16 msgLen][pb]` | 324 | story、chat、storychapter、storychaptertimestamp、buff、skill… |
| A-nokey | `[u16 msgLen][pb]` | 29 | drop、droppkg、battlepass、signin、rank… |
| B-strkey | `[u16 keyStrLen][utf8 key][u16 msgLen][pb]` | 13 | uitext、config、topbar、attribute、mallshop、gamepadaction… |
| C-u64key | `[u32 key][u32 unk][u16 msgLen][pb]` | 3 | monstervaluetemplete 及 adjust/modify 系列 |

对后三种布局，`parseTableBytes` 会在「行头截断 / 未知 wire type / 行数不符」处抛错（实测正是如此，例如 drop 报「消息越界」、uitext 报「未知 wire type 4」），**不会产出错误数据**。

**结论**：
- ✅ 对本项目实际消费的四张表，解析器正确且经独立交叉验证。
- ⚠️ 若未来要解析 A-nokey / B-strkey / C-u64key 布局的表（如 uitext 本地化表、attribute 属性表），需要先做布局探测（按行头结构逐个尝试，行数与头部一致者胜出）再扩展解析器；现有代码的 fail-fast 设计保证了扩展前的安全。
- 布局变体清单与验证脚本已存于 `verify-tmp/`（`_final2.ts` 为全库分类扫描），可复用。

---

## 附：独立逐 tag 解码 story.bytes 行 0 的原始输出

```
f1 varint=100
f2 str="BAm01_05"
f4 varint=1
f5 str="Story.100.4"
f6 str="Story.100.1"
f7 str="Story.100.2"
f8 varint=101
f9 str="C01_05"
f11 varint=1
f13 varint=102
f14 str="[{"Tid":2,"Qty":30}]"
f15 str="STm01_05"
f18 varint=1010201
f19 varint=10102
f20 str="5"
f21 str="Story.100.3"
```
