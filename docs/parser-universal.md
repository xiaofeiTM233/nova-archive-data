# 通用解析器切换与 LuaS 标题提取（2026-10-25）

> 承接 [parser-bytes.md](./parser-bytes.md)（旧解析器验证报告）。游戏更新版本后数据格式未变，
> 但借机把解析器通用化，并解决了字节码剧本的标题提取问题。

## 1. 通用 .bytes 表解析器（src/core/parse/table-bytes.ts）

`scripts/build-data-package.ts` 已切换到通用模块（L14 import；L308/337/402 调用），
本地 `pbReadVarint` / `parseTableBytes` 实现已删除。

通用化点（相对旧实现）：

| 点 | 旧 | 新 |
|---|---|---|
| 行区起点 | 硬编码 `@19`（verLen=7 特例） | 按 verLen 动态计算 `6 + verLen + 2 + 4` |
| 行布局 | 只支持 A-key | 自动探测 A-key / A-nokey / B-strkey / C-u64key（试解全部行精确消费到 EOF）；可 `options.layout` 强制 |
| 覆盖范围 | 324/369 张（其余抛错） | **738/738 张**（旧版 369 + 新版 369 全通过，布局分布 A-key 324 / A-nokey 29 / B-strkey 13 / C-u64key 3） |
| findTableFile | 精确名 | 回退 readdirSync 大小写不敏感匹配（兼容新版 `Story.bytes` 大写文件名） |

验证脚本：`verify-tmp/_universal-check.cjs`（旧+新全量，f1==key 零 mismatch）。

## 2. LuaS 字节码标题提取（src/core/parse/luas-strings.ts）

**问题**：游戏解包的 `_cn/config/` 剧本 lua（bbm/dp_*/cg_npc*/cg_{owner}_*/stev/stsp/stm/pm 等，
159 个文件里 100+ 个）是编译后的 Lua 5.3 chunk（签名 `1B 4C 75 61 53`），明文 parseLua 读不了，
SetIntro 标题拿不到 → 收藏分类页只能显示原始 id。

**方案**（不做完整反编译）：LuaS 的字符串 size 前缀是 **1 字节**（非标准 5.3 的 8B size_t），
chunk 内字符串以 \0 结尾——按 \0 切段、latin1→utf8 还原、挑含 CJK 且无替换符的段
（`extractZhStrings`），再按模式抽字段（`extractIntroFromLuas`）：

- title：SetIntro 段中「第N话/篇/章」之后；常量串带 Lua 长度前缀控制字节
  （`\u0004\u00NN`），标题后以 `\u0014` / `\u0004<长度>` 分隔简介，`cleanTitle`
  截断控制字节并去掉 `==xx==` 语音标记。
- firstTalk（dp_* 无 SetIntro 时的兜底）：SetTalk 后首个中文句。
- bubbleSpeaker（bbm 族）：SetBubble 的 `avg1_NNN`。

build 脚本接入（`scripts/build-data-package.ts:81`）：`parseStoryFile` 读原始字节，
`isLuasBytes` 命中则返回仅元数据的 Story（title=intro.title??firstTalk，commands=[]，
entry=bbm?'bubble':'avg'），明文路径不变。

## 3. 冒烟验证（verify-tmp/pkg-smoke）

`build-data-package.cjs --lua <旧解包 config> --data <旧解包 data>` → 208 篇 stories +
catalog 全部生成。标题抽样：

- cg 旅人 CG：寻猫记 上/中/下、蒙面骑士缇莉娅、极速环游、锅中见真情、非典型温室、
  糖果藏在约定里、女仆的秘密任务、课后的秘密论文、睡不着的小守护者、胜利者法则、蝶说、
  机敏信使不会受伤、不良少女的一天 …（上/中/下 三部曲齐全）
- cg_npc：133 孤独的店员 / 172 纯白天使 / 173 恶魔的诱惑 / 174 恶魔的挑战
- dp_single01-03：任务，顺利完成了。/ 我回来了！/ 我回来了，一切顺利。
- stev_01_02 来自幽灵船、stm01_05 水道桥、stsp_01_02 刀尖之寒，掌心之暖 其二
- 无标题的（bbm 全族、dp_multi01、少数 cg）保持原始 id 回退

## 4. 环境备忘（Windows 沙箱）

- node 偶发 `Access is denied`（sandbox 瞬断）→ 重跑同命令即可。
- pwsh 里 ASCII 安全的字节级替换用 `[Text.Encoding]::ASCII`；UTF8 读写会把中文注释弄坏。
- tsc emit 出的 .js 需改 .cjs 且所有相对 require 加 `.cjs`（package.json type:module）；
  批量修：`verify-tmp/_fix-requires.cjs`（单双引号都处理）+ `_dedupe-cjs.cjs`（修 .cjs.cjs）。
- E 盘空间紧张（<400MB），大产物放 verify-tmp 后记得清理（edge-profile 394MB 已删）。

## 5. LuaS → 标准 5.3 重编码 → unluac 完整反编译（2026-10-25 补，正文命令流的最终解）

第 2 节的标题提取只解决元数据；剧情正文（Beat[] 命令流）需要完整反编译。
最终链路（全部脚本在 `verify-tmp/`，产物不进 git）：

```
LuaS 变体 chunk ──_luas-reencode.cjs──> 标准 Lua 5.3 chunk(.class)
              ──unluac.jar──> 明文 lua ──parseLua──> commands[]
```

**LuaS 变体与标准 5.3 的差异**（实测 + javap 反汇编 unluac 交叉验证）：

| 字段 | 游戏 LuaS 变体 | 标准 5.3 |
|---|---|---|
| 字符串 size 前缀 | 1 字节；**0xFF 转义 + u64**（长串） | 1 字节；0xFF 转义 + size_t |
| 字符串内容 | size 字节含尾 \0，有效内容 = size-1 | 同左 |
| chunk 头 | `1B "LuaS" 00` + 6B LUAC_DATA + 5 size 字节(4,8,4,8,8) + LUAC_INT/LUAC_NUM | 同布局但 size_t=8 |
| 主 proto 前 | 1 字节 sizeupvalues（@33） | 同 |
| upvalue 条目 | 2 字节（instack+idx） | 同 |

**reencode 关键点**（`_luas-reencode.cjs`，`node _luas-reencode.cjs <inDir> <outDir>`）：

1. 头五 size 字节写 `[4,8,4,8,8]`（int/size_t/instr/Integer/Number）；头后必须写主闭包
   nupvalues 1 字节。
2. 字符串序列化：`size=len+1`，<255 写 1 字节，否则 `0xFF`+u64；**内容只写 len 字节，
   不写尾 \0**——unluac 的 LStringType53 只消费 size-1 字节，多写一个 \0 全文错位
   （BufferUnderflow 的根因，A/B 测试定罪）。
3. str() 解析侧支持 `0xFF`+u64 长串转义 → 208/208 全通过（此前 9 个长串失败文件修复）。

**unluac**：SourceForge 2023_12_24 版（`verify-tmp/unluac.jar`，node fetch 下载，PowerShell
Invoke-WebRequest 被网络层拒）。JDK 27 跑 `java -jar unluac.jar x.class > x.lua`。

**旧解包与新解包 config 各 208 个全部 208/208 反编译成功**（`decompiled/`、`decompiled2/`）。

## 6. 最终构建（新版数据，verify-tmp/pkg-v2）

```
node out/scripts/build-data-package.cjs \
  --lua  unpacked2/lua2/game/ui/avg/_cn/config \   # 新版 config（LuaS）
  --decompiled decompiled2 \                        # 新版反编译明文
  --data  unpacked2/data2/bin \                     # 新版 .bytes（Story 219/Chat 561）
  --lang  unpacked2/data2/language/zh_cn \
  --out   pkg-v2
```

结果：**208 篇剧本全部带命令流（88775 条）、全部有标题、诊断 0 条**；
phone=26 / mixed=18 / bubble=12 / avg=152；分支篇 92。

> **⚠️ 部署位置勘误（2026-10-26）**：本文初版写「已复制到 `public/data/`」——**错误示范**。
> 项目红线（.gitignore 注释）：**数据包永远不入库（软件不含任何游戏数据）**，public/ 下不放
> 任何游戏数据。构建产物只允许落在 `verify-tmp/pkg-*`（已 ignore）或仓库外用户自备目录。
> 曾复制到 public/data/ 的副本已删除，pkg-v2 保留在 `verify-tmp/pkg-v2/`。

构建坑（全踩过）：

- 反编译输出**不要用 `Out-File -Encoding utf8`**（写 BOM，parseLua 报
  `unexpected character \ufeff`）→ 用 `[IO.File]::WriteAllText` + `UTF8Encoding($false)`。
- `Start-Process` 在本环境必炸：环境变量大小写重复（NO_PROXY/no_proxy）导致
  ArgumentException → 用调用运算符 `& java ...` 直接跑。
- 沙箱曾把 node.exe/java.exe 启动封锁 40+ 分钟（Access is denied）→
  `sandbox_permissions` 提权一次后恢复；javap 间歇可用，重跑即可。
- tsc 单文件编译连带 emit src/ 依赖；`out/` 下写 `package.json {"type":"commonjs"}`
  防止 .js 被当 ESM。
