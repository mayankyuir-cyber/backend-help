import { createMiddleware } from 'hono/factory'
import type { AppBindings } from '../types/hono.js'
import { incrHttp, observeHttpDuration } from '../lib/metrics.js'

export const metricsMiddleware = createMiddleware<AppBindings>(async (c, next) => {
  const start = performance.now()
  await next()
  const dur = Math.round(performance.now() - start)
  // Use the mounted path as “route” label; for simplicity, use pathname
  const url = new URL(c.req.url)
  const route = url.pathname.replace(/\d+/g, ':id') // basic id normalization
  observeHttpDuration(route, dur)
  incrHttp(c.req.method, route, c.res.status ?? 200)
})
