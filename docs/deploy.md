# 部署（Vercel 静态分发）

构建在 Vercel Build 里完成，产物作为静态资源随部署分发，运行时不跑任何 Node 代码。

## 配置

`vercel.json` 已固定三件事：

| 项 | 值 | 原因 |
|---|---|---|
| `buildCommand` | `npm run pipeline -- --source remote --deploy public/data` | 构建期取数、出包并落到输出目录 |
| `outputDirectory` | `public` | 数据包整体当静态资源发布 |
| `installCommand` | `npm ci` | 用 lock 文件保证构建可复现 |
| `headers` | `/data/(.*)` 加 `Access-Control-Allow-Origin: *` | 查看器与数据包不同源，静态服务默认不发 CORS 头 |

`public/data` 已写入 `.gitignore`，仓库里永远没有游戏数据。

## 首次接入

1. 在 Vercel 导入本仓库，Framework Preset 选 Other。
2. 环境变量里**不要**设置 `NOVA_GAME_DIR`——设置了 `--source auto` 会走 local 模式，而构建机没有 Python 与 JDK。
3. 触发一次部署，构建日志应出现 `模式：remote` 与「✓ 数据包通过验收」。
4. 查看器的数据源地址填 `https://<域名>/data`（该目录下就是 manifest.json）。

## 自动跟随上游

用 Vercel 内置 Cron 打 `api/rebuild.ts`，由它调用部署 Hook 触发重建。上游数据在构建期才拉取，所以重建同一份提交等于用最新上游数据重新出包。

| 环境变量 | 必填 | 作用 |
|---|---|---|
| `DEPLOY_HOOK_URL` | 是 | 项目 Settings → Git → Deploy Hooks 生成的 URL，路由 POST 它触发重建 |
| `CRON_SECRET` | 否 | 设置后 Vercel 会带 `Authorization: Bearer <值>`，路由据此拒绝其他来源 |

`vercel.json` 里的 `crons` 已固定为每天 03:00（`0 3 * * *`）。Hobby 计划只允许每天一次，Pro 可改更密；改完重新部署才生效。

路由返回 202 表示已触发，401 是密钥不匹配，500 是 `DEPLOY_HOOK_URL` 未配置，502 是 Hook 本身调用失败。

## 校验

部署完成后三个端点都应返回 200，且带 `access-control-allow-origin: *`（由 `vercel.json` 的 `headers` 注入）：

```bash
curl -sI https://<域名>/data/manifest.json
curl -sI https://<域名>/data/stories/index.json
curl -sI https://<域名>/data/text/zh-CN/achievement.json
```

## 注意

- 每次重建都会重新上传约 107MB 静态产物；更新频繁时改为把产物推对象存储、静态侧只留 manifest 指针。
- 构建机需能访问 GitHub（稀疏克隆），私有网络环境下会卡在取数步骤。
- 构建时长与游戏版本无关，实测 remote 模式全链约 6 秒（不含 clone）。
