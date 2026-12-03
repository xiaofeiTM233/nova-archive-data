// Cloudflare Workers 部署入口，职责与 Vercel 版 api/rebuild.ts 完全一致：POST Deploy Hook 触发一次新构建。
// 上游数据是构建期才拉的，所以「重建同一份提交」等价于「用最新上游数据重新出包」。

interface Env {
  DEPLOY_HOOK_URL?: string
  CRON_SECRET?: string
}

// 统一 JSON 响应出口，对齐 api/rebuild.ts 的 res.status().json() 行为
function respond(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// null 表示 Hook 未配置；调用抛错时由 fetch 路由转 502、由 scheduled 直接失败给平台侧看
async function triggerRebuild(env: Env): Promise<{ ok: boolean; status: number } | null> {
  const hook = env.DEPLOY_HOOK_URL
  if (hook === undefined || hook === '') {
    return null
  }
  const upstream = await fetch(hook, { method: 'POST' })
  return { ok: upstream.ok, status: upstream.status }
}

export default {
  // 静态资源优先匹配，只有未命中的请求才进到这里
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/api/rebuild') {
      return respond(404, { error: 'not found' })
    }
    const secret = env.CRON_SECRET
    // 部署期已保证 CRON_SECRET 存在（缺失时由 scripts/ensure-cron-secret.ts 生成占位密钥），
    // 这里保留「未配置则不拦」只为兼容手工部署；正常路径下密钥必然存在
    if (secret !== undefined && secret !== '' && request.headers.get('authorization') !== `Bearer ${secret}`) {
      return respond(401, { error: 'unauthorized' })
    }
    const outcome = await triggerRebuild(env)
    if (outcome === null) {
      return respond(500, { error: 'DEPLOY_HOOK_URL 未设置' })
    }
    return respond(outcome.ok ? 202 : 502, { triggered: outcome.ok, hookStatus: outcome.status })
  },

  // Cron Triggers 由平台内部直呼，不经公网，因此不走 CRON_SECRET
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const outcome = await triggerRebuild(env)
    if (outcome === null || !outcome.ok) {
      const detail = outcome === null ? 'DEPLOY_HOOK_URL 未设置' : `hook status ${outcome.status}`
      throw new Error(`rebuild trigger failed: ${detail}`)
    }
  },
} satisfies ExportedHandler<Env>
