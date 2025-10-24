import { createMiddleware } from 'hono/factory'
import type { AppBindings } from '../types/hono.js'
import { logger } from '../lib/logger.js'

export const logging = createMiddleware<AppBindings>(async (c, next) => {
  const startedAt = (c.get('startedAt') as number) ?? performance.now()
  const reqId = (c.get('reqId') as string) ?? 'n/a'
  const { method } = c.req
  const url = new URL(c.req.url)
  const path = url.pathname

  try {
    await next()
  } finally {
    const dur = Math.round(performance.now() - startedAt)
    const status = c.res.status ?? 200
    logger.info({
      reqId, method, path, status, dur,
      ip: c.req.header('x-forwarded-for') || c.req.header('x-real-ip') || '',
      ua: c.req.header('user-agent') || '',
    }, 'http')
  }
})
