# 部署（静态分发）

构建在平台侧完成，`public/` 整体当静态资源发布，运行时不跑任何 Node 代码。支持两个部署目标，产出完全一致，可并行部署、随时切换：

| | Vercel | Cloudflare Workers |
|---|---|---|
| 静态资源 | `public`（`vercel.json` 的 `outputDirectory`） | `public`（`wrangler.jsonc` 的 `assets.directory`） |
| 定时重建 | Vercel Cron 打 `api/rebuild.ts` 路由 | Cron Triggers 直呼 `worker/index.ts` 的 `scheduled` |
| 跨域头 | `vercel.json` 的 `headers` | `public/_headers` |

`public/data` 已写入 `.gitignore`，仓库里永远没有游戏数据；入库的部署文件只有 `vercel.json`、`api/rebuild.ts`、`wrangler.jsonc`、`worker/index.ts`、`public/_headers`。包内 JSON 一律紧凑序列化，无需预压 `.gz`：两个平台的边缘都会对文本响应自动 brotli/gzip 压缩，预压缩文件只是重复收益。

## Vercel

### 配置

`vercel.json` 已固定四件事：

| 项 | 值 | 原因 |
|---|---|---|
| `buildCommand` | `npm run pipeline -- --source remote --deploy public/data` | 构建期取数、出包并落到输出目录 |
| `outputDirectory` | `public` | 数据包整体当静态资源发布 |
| `installCommand` | `npm ci` | 用 lock 文件保证构建可复现 |
| `headers` | `/data/(.*)` 加 `Access-Control-Allow-Origin: *` | 查看器与数据包不同源，静态服务默认不发 CORS 头 |

### 首次接入

1. 在 Vercel 导入本仓库，Framework Preset 选 Other。
2. 环境变量里**不要**设置 `NOVA_GAME_DIR`——设置了 `--source auto` 会走 local 模式，而构建机没有 Python 与 JDK。
3. 触发一次部署，构建日志应出现 `模式：remote` 与「✓ 数据包通过验收」。
4. 查看器的数据源地址填 `https://<域名>/data`（该目录下就是 manifest.json）。

### 自动跟随上游

用 Vercel 内置 Cron 打 `api/rebuild.ts`，由它调用部署 Hook 触发重建。上游数据在构建期才拉取，所以重建同一份提交等于用最新上游数据重新出包。

| 环境变量 | 必填 | 作用 |
|---|---|---|
| `DEPLOY_HOOK_URL` | 是 | 项目 Settings → Git → Deploy Hooks 生成的 URL，路由 POST 它触发重建 |
| `CRON_SECRET` | 否 | 设置后 Vercel 会带 `Authorization: Bearer <值>`，路由据此拒绝其他来源 |

`vercel.json` 里的 `crons` 已固定为每天 03:00（`0 3 * * *`，UTC）。Hobby 计划只允许每天一次，Pro 可改更密；改完重新部署才生效。

路由返回 202 表示已触发，401 是密钥不匹配，500 是 `DEPLOY_HOOK_URL` 未配置，502 是 Hook 本身调用失败。

### 校验

部署完成后三个端点都应返回 200，且带 `access-control-allow-origin: *`（由 `vercel.json` 的 `headers` 注入）：

```bash
curl -sI https://<域名>/data/manifest.json
curl -sI https://<域名>/data/stories/index.json
curl -sI https://<域名>/data/text/zh-CN/achievement.json
```

### 注意

- 每次重建都会重新上传约 52MB 静态产物；更新频繁时改为把产物推对象存储、静态侧只留 manifest 指针。
- 构建机需能访问 GitHub（稀疏克隆），私有网络环境下会卡在取数步骤。
- 构建时长与游戏版本无关，实测 remote 模式全链约 6 秒（不含 clone）。

## Cloudflare Workers

### 配置

`wrangler.jsonc` 已固定四件事：

| 项 | 值 | 原因 |
|---|---|---|
| `assets.directory` | `public` | 数据包整体当静态资源发布；命中资源的请求不经过 Worker，也不消耗调用额度 |
| `main` | `worker/index.ts` | 只接未命中资源的请求：`/api/rebuild` 路由 + Cron 的 `scheduled` 处理器 |
| `triggers.crons` | `0 3 * * *`（UTC） | 与 Vercel 同一时刻触发每日重建 |
| `public/_headers` | `/data/*` 注入 `Access-Control-Allow-Origin: *` 与 300 秒缓存 | 与 `vercel.json` 的 `headers` 等价；`*` 按贪婪匹配覆盖 `/data` 下所有层级 |

构建命令不写进 `wrangler.jsonc` 的 `build.command`：Workers Builds 不认它作 CI 构建命令（须在控制台设置），写进去反而有双重构建的坑，所以云端在控制台配、本地走 `npm run deploy:cf` 脚本。

### 首次接入

方式 A——Workers Builds（Git 连接，云端构建）：

1. 在 Cloudflare 控制台 Workers & Pages → Create → 连接本仓库。
2. Build command 填 `npm run pipeline -- --source remote --deploy public/data`（依赖按 lockfile 自动安装；环境变量**不要**设置 `NOVA_GAME_DIR`，原因同 Vercel）。
3. Deploy command 保持默认 `npx wrangler deploy`，触发一次构建，日志应出现 `模式：remote` 与「✓ 数据包通过验收」。
4. 查看器的数据源地址填 `https://<域名>/data`，默认域名为 `<name>.<子域>.workers.dev`。

方式 B——本地 / 自有 CI：

```bash
npx wrangler login
npm run deploy:cf    # = pipeline（remote → public/data）+ wrangler deploy
```

### 自动跟随上游

Cron Triggers 每天 03:00 UTC 直呼 Worker 的 `scheduled` 处理器，由它 POST `DEPLOY_HOOK_URL` 触发重建——与 Vercel 版同一套语义，只是平台内部直呼、不再经过 HTTP 路由。

| 环境变量 | 必填 | 作用 |
|---|---|---|
| `DEPLOY_HOOK_URL` | 是 | Settings → Builds → Deploy Hooks 生成的 URL（URL 即凭证，裸 POST 触发；也可填任何 POST 即触发构建的 URL） |
| `CRON_SECRET` | 否 | 只拦 `/api/rebuild` 的公网请求；`scheduled` 是平台内部调用，不走密钥 |

Git 连接方式在 Worker 的 Settings → Variables and Secrets 配置；CLI 部署方式用 `npm run deploy:cf`——它会先跑 `scripts/ensure-cron-secret.ts`，`.dev.vars` 里没有 `CRON_SECRET` 时**自动生成随机占位密钥**并作为 Worker 变量注入，已有则原样复用。

`worker/index.ts` 与 `api/rebuild.ts` 的返回码完全一致：202 已触发，401 密钥不匹配，500 `DEPLOY_HOOK_URL` 未配置，502 Hook 调用失败；`scheduled` 触发失败时直接抛错，Cron 执行会在控制台标记为失败。

### 本地调试

```bash
npm run pipeline -- --source remote --deploy public/data   # 先出包，否则 /data/* 404
npm run dev:cf                                             # wrangler dev，默认 http://127.0.0.1:8787
npx wrangler dev --test-scheduled                          # 额外暴露 /__scheduled，手动触发 scheduled
```

本地环境变量写 `.dev.vars`（已 gitignore），格式与 `wrangler secret` 同名同义。

### 校验

与 Vercel 完全相同的三个端点 + 手动触发重建：

```bash
curl -sI https://<域名>/data/manifest.json                  # 应带 access-control-allow-origin: *（由 public/_headers 注入）
curl -s -X POST -H "Authorization: Bearer <CRON_SECRET>" https://<域名>/api/rebuild
```

### 注意

- **密钥占位回退**：`npm run deploy:cf` 在 `CRON_SECRET` 缺失时随机生成一个并注入 Worker，公网路由因此总有密钥可校验，不会裸奔；手工直接 `wrangler deploy` 且未配密钥时退回不拦（与 Vercel 一致）。
- 静态资源请求免费不限量；Worker 调用只被 `/api/rebuild` 与每天一次的 Cron 消耗（免费版每日 10 万次）。
- 免费版单 Worker 限 20,000 个静态文件、单文件 ≤ 25 MiB；当前包 916 个文件、最大单文件约 10.6MB（search-index.json，列式行存储），余量充足，超限时拆分或升级付费版。
- 构建机需能访问 GitHub（稀疏克隆），与 Vercel 相同。
- 每次重建同样会重新上传约 52MB 静态产物；Workers 无单项目带宽计费，但更新频繁时可参照 Vercel 的对象存储方案。
