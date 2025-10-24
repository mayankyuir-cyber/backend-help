// src/middleware/rateLimit.ts
import type { Context, Next } from 'hono'
import { HTTPException } from 'hono/http-exception'

// Simple in-memory rate limiter (for dev/testing).
// For production, replace with Redis-based store.
type RateLimitOptions = {
  windowMs?: number
  max?: number
  message?: string
}

const hits = new Map<string, { count: number; expires: number }>()

export function rateLimit(options: RateLimitOptions = {}) {
  const windowMs = options.windowMs ?? 60_000 // 1 minute
  const max = options.max ?? 100
  const message = options.message ?? 'Too many requests, please try again later.'

  return async (c: Context, next: Next) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('cf-connecting-ip') ||
      c.req.header('x-real-ip') ||
      c.env?.REMOTE_ADDR ||
      'unknown'

    const now = Date.now()
    const record = hits.get(ip)

    if (!record || record.expires < now) {
      hits.set(ip, { count: 1, expires: now + windowMs })
    } else {
      record.count++
      if (record.count > max) {
        throw new HTTPException(429, { message })
      }
    }

    await next()
  }
}
