import { createMiddleware } from 'hono/factory'
import type { AppBindings } from '../types/hono.js'
import { randomUUID } from 'node:crypto'

export const requestContext = createMiddleware<AppBindings>(async (c, next) => {
  const started = performance.now()
  const reqId = c.req.header('x-request-id') || randomUUID()
  c.set('reqId', reqId)
  c.set('startedAt', started)
  c.res.headers.set('x-request-id', reqId)
  await next()
  const dur = Math.round(performance.now() - started)
  // Server-Timing for browser tooling
  c.res.headers.append('Server-Timing', `app;dur=${dur}`)
})
