# nova-archive-data — 星塔旅人 剧情数据包生产

产出《星塔旅人》剧情数据包，供 [nova-archive](../nova-archive)（剧情查看器）消费。

**本仓库不含任何游戏数据**：产物只落 `work/` 与 `public/data/`（均已 gitignore），永不入库。

## 分工

| | nova-archive（查看器） | nova-archive-data（本仓库） |
|---|---|---|
| 运行时解析 | 不需要 —— 数据包已存解析后的 IR | Lua/字节码 → IR（`src/parse/`）|
| 数据生产 | 无 | 构建、验收、静态服务 |
| 共用纯函数 | `core/parse/markup` `core/parse/text-rules` `core/passes/*` `core/data/types` | `src/shared/*` `src/data/types` |

共享层在两边各存一份（本仓库 `src/shared/`，查看器 `src/core/`），靠 `npm run check:sync` 做字节级比对防止漂移。

## 数据来源

管线支持两种取数模式，二者产出一致的数据包：

| 模式 | 数据来源 | 依赖 | 适用 |
|---|---|---|---|
| `remote` | [ss-lua](https://github.com/MakoStar/ss-lua) 的明文 Lua + [ss-data](https://github.com/MakoStar/ss-data) 的配置表 JSON | 仅 Node | 云端构建、CI |
| `local` | 本机游戏安装目录的 `*.arcx`（Python 解包 + JDK 反编译） | Python、JDK | 游戏更新先于上游仓库时 |

`--source auto`（默认）在有 `NOVA_GAME_DIR` 时走 local，否则走 remote。

## 用法

```bash
npm install
npm run pipeline                    # 全链：取数 → 出包 → 验收（模式自动判定）
npm run pipeline -- --source remote --offline   # 用已同步的 work/sources 重建
npm run pipeline -- --source local --no-unpack  # 复用已有 work/unpacked2
npm run pipeline -- --deploy public/data        # 构建后落部署目录
npm run fetch:sources                # 只同步上游仓库（sparse clone，跟 main）
npm run verify:tables -- --bytes <解包数据目录> --json <ss-data 的 CN/bin>  # 表等价性门禁
npm run verify:package -- --base <基线包> --target <新包>                    # 数据包回归对比
npm run build:data -- --lua <剧本目录> --preset <preset目录> --lang <文本目录> --data <表目录> --out <输出目录>
npm run refresh:activity -- --data <表目录> --out <数据包目录>               # 只刷新活动期次对照表
npm run serve:data                   # 本地静态服务 http://localhost:4174（CORS）
npm run deploy:cf                  # 出包并部署到 Cloudflare Workers（先 npx wrangler login）
npm run dev:cf                     # 本地跑 Cloudflare Workers（需先构建 public/data）
npm run check:sync                   # 校验共享层与查看器一致
```

local 模式的游戏安装路径通过环境变量 `NOVA_GAME_DIR` 指定（默认 `D:\bilibili Game\StellaSora\StellaSora Game\Persistent_Store`）。

## 目录

```
src/parse/     Lua 与 protobuf 字节码解析、活动对照表（仅本仓库使用）
src/shared/    与查看器共用的纯函数（markup / text-rules / passes）
src/data/      数据包契约类型与数值表读取层（tables.ts）
scripts/       构建流水线、取数、验收、静态服务、共享层校验
api/           Vercel 定时重建路由
worker/        Cloudflare Workers 部署入口（定时重建路由 + Cron 处理器）
tools/         arcx 解包脚本（仅 local 模式）
work/          中间产物与数据包输出（gitignore）
```

## 相关文档

- 数据包规范：[`data-model.md`](../nova-archive/docs/data-model.md)
- 解析管线：[`parser.md`](./docs/parser.md)
- 部署（Vercel / Cloudflare Workers）：[`deploy.md`](./docs/deploy.md)
- 迁移计划：[`plan-typescript.md`](./docs/plan-typescript.md)
