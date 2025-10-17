import { createMiddleware } from 'hono/factory'
import type { Context } from 'hono'
import { eq } from 'drizzle-orm'
import { verifyToken } from '../lib/jwt.js'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import type { AppBindings, AppUser } from '../types/hono.js'

/** Extract Bearer token */
function parseBearer(c: Context) {
  const header = c.req.header('authorization')
  if (!header) return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1] ?? null
}

/**
 * Attach user if present (non-blocking)
 */
export const attachUserIfPresent = createMiddleware<AppBindings>(async (c, next) => {
  try {
    const token = parseBearer(c)
    if (!token) return await next()

    const payload = verifyToken(token) as { sub: number } | null
    if (!payload?.sub) return await next()

    const [u] = await db.select().from(users).where(eq(users.id, payload.sub))
    if (u) {
      const appUser: AppUser = {
        id: u.id,
        email: u.email,
        name: (u as any).name ?? null,
        role: (u as any).role ?? 'user',
      }
      c.set('user', appUser)
    }
  } catch {
    // ignore malformed token
  }
  await next()
})

/** Alias for backwards compatibility */
export const withAuthIfPresent = attachUserIfPresent

/** Require any authenticated user */
export const requireAuth = createMiddleware<AppBindings>(async (c, next) => {
  const user = c.get('user')
  if (!user) return c.json({ error: 'Unauthorized' }, 401)
  return next()
})

/** Require one of several roles */
export const requireAnyRole = (...roles: AppUser['role'][]) =>
  createMiddleware<AppBindings>(async (c, next) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'Unauthorized' }, 401)
    if (user.role === 'admin' || roles.includes(user.role)) return next()
    return c.json({ error: 'Forbidden: insufficient role' }, 403)
  })

/**
 * ✅ Backward-compatible alias — some routes import `requireRole`
 * It simply wraps `requireAnyRole` for single-role checks.
 */
export const requireRole = (role: AppUser['role']) => requireAnyRole(role)

/** Get the authenticated user (typed) */
export function getUser(c: Context<AppBindings>): AppUser {
  const u = c.get('user')
  if (!u) throw new Error('getUser() called without an authenticated user')
  return u
}
