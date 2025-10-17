import { createMiddleware } from 'hono/factory'
import { verifyToken } from '../lib/jwt.js'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { eq } from 'drizzle-orm'

// If Authorization header exists, verify & attach user; otherwise continue as public.
// If header exists but is invalid, we still continue as public (no 401),
// so public content keeps working even with a bad/expired token.
export const optionalAuth = createMiddleware(async (c, next) => {
  const hdr = c.req.header('authorization')
  if (!hdr) return next()

  const token = hdr.replace(/^Bearer\s+/i, '').trim()
  if (!token) return next()

  try {
    const payload = verifyToken(token) as { sub: number } | null
    if (!payload) return next()

    const [u] = await db.select().from(users).where(eq(users.id, payload.sub))
    if (u) c.set('user', u)
  } catch {
    // swallow and continue as public
  }
  await next()
})
