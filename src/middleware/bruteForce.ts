// back/src/middleware/bruteForce.ts
import type { Context, Next } from 'hono'

type BucketKey = string
type AttemptInfo = { count: number; first: number; lockedUntil?: number }

const mem = new Map<BucketKey, AttemptInfo>()

function now() { return Date.now() }

export function bruteForceGuard(opts?: {
  // sliding window for counting attempts (ms)
  windowMs?: number
  // lockout duration after threshold breach (ms)
  lockoutMs?: number
  // max failed attempts allowed within window
  maxAttempts?: number
  // key builder (default: IP + route)
  key?: (c: Context) => string
}) {
  const windowMs = opts?.windowMs ?? Number(process.env.BF_WINDOW_MS ?? 5 * 60_000) // 5 min
  const lockoutMs = opts?.lockoutMs ?? Number(process.env.BF_LOCKOUT_MS ?? 15 * 60_000) // 15 min
  const maxAttempts = opts?.maxAttempts ?? Number(process.env.BF_MAX_ATTEMPTS ?? 10)

  const keyFn =
    opts?.key ??
    ((c: Context) => {
      const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'ip:unknown'
      return `${ip}::${c.req.path}`
    })

  function touch(key: string, success: boolean) {
    const t = now()
    const info = mem.get(key)
    if (success) {
      // reset bucket on success
      if (info) mem.delete(key)
      return
    }
    if (!info) {
      mem.set(key, { count: 1, first: t })
      return
    }
    // window slide
    if (t - info.first > windowMs) {
      mem.set(key, { count: 1, first: t })
    } else {
      info.count += 1
      if (info.count >= maxAttempts) {
        info.lockedUntil = t + lockoutMs
      }
      mem.set(key, info)
    }
  }

  return async (c: Context, next: Next) => {
    const key = keyFn(c)
    const info = mem.get(key)
    const t = now()

    if (info?.lockedUntil && t < info.lockedUntil) {
      const retryAfterSec = Math.ceil((info.lockedUntil - t) / 1000)
      c.header('Retry-After', String(retryAfterSec))
      return c.json(
        {
          error: 'Too many failed attempts. Please try again later.',
          retryAfterSec,
        },
        429,
      )
    }

    // Wrap the handler to catch auth failures
    try {
      await next()
      // If the route handler marked auth failure, it should set `c.set('authFailed', true)`
      const failed = c.get('authFailed') === true
      touch(key, !failed)
    } catch (e: any) {
      // Assume failures increment attempts (conservative)
      touch(key, false)
      throw e
    }
  }
}
