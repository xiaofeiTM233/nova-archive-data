// 定时重建入口：Vercel Cron 打这个路由，由它调用部署 Hook 触发一次新构建。
// 上游数据是构建期才拉的，所以「重建同一份提交」等价于「用最新上游数据重新出包」。
interface CronRequest {
  headers: Record<string, string | string[] | undefined>
}

interface CronResponse {
  status(code: number): CronResponse
  json(body: unknown): void
}

// 用经典 (req, res) 签名，不额外引入 @vercel/node 类型依赖
export default async function handler(req: CronRequest, res: CronResponse): Promise<void> {
  const auth = req.headers.authorization
  const secret = process.env.CRON_SECRET
  if (secret !== undefined && secret !== '' && auth !== `Bearer ${secret}`) {
    res.status(401).json({ error: 'unauthorized' })
    return
  }
  const hook = process.env.DEPLOY_HOOK_URL
  if (hook === undefined || hook === '') {
    res.status(500).json({ error: 'DEPLOY_HOOK_URL 未设置' })
    return
  }
  const upstream = await fetch(hook, { method: 'POST' })
  res.status(upstream.ok ? 202 : 502).json({ triggered: upstream.ok, hookStatus: upstream.status })
}
