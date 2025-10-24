// backend/src/middleware/auth.ts
import { createMiddleware } from 'hono/factory'
import type { Context, Next } from 'hono'
import { eq } from 'drizzle-orm'
import { verifyToken } from '../lib/jwt.js'
import { readSession } from '../lib/session.js'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import type { AppBindings, AppUser } from '../types/hono.js'

/** Extract Bearer token (case-insensitive header) */
function parseBearer(c: Context) {
  const header = c.req.header('authorization') || c.req.header('Authorization')
  if (!header) return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

/** Load fresh user from DB to avoid stale role claims */
async function loadUser(userId: number): Promise<AppUser | null> {
  if (!Number.isFinite(userId)) return null
  const [u] = await db.select().from(users).where(eq(users.id, userId))
  if (!u) return null
  return {
    id: u.id,
    email: u.email,
    name: (u as any).name ?? null,
    role: (u as any).role ?? 'user',
  }
}

/** Try authenticate via Bearer JWT */
async function authFromBearer(c: Context): Promise<AppUser | null> {
  const token = parseBearer(c)
  if (!token) return null
  try {
    const payload = verifyToken(token) as { sub?: number } | null
    const sub = Number(payload?.sub)
    if (!Number.isFinite(sub)) return null
    return await loadUser(sub)
  } catch {
    // malformed/expired token
    return null
  }
}

/** Try authenticate via session cookie */
async function authFromSession(c: Context): Promise<AppUser | null> {
  const sess = await readSession(c) // expects { userId: number } if present
  if (!sess?.userId) return null
  return await loadUser(Number(sess.userId))
}

/**
 * Attach user if present (non-blocking)
 * - Accepts Bearer or session cookie
 */
export const attachUserIfPresent = createMiddleware<AppBindings>(async (c, next) => {
  try {
    const user = await authFromBearer(c) || await authFromSession(c)
    if (user) c.set('user', user)
  } catch {
    // ignore and proceed as anonymous
  }
  await next()
})

/** Alias for backwards compatibility */
export const withAuthIfPresent = attachUserIfPresent
export const optionalAuth = attachUserIfPresent

/** Require any authenticated user (Bearer OR session) */
export const requireAuth = createMiddleware<AppBindings>(async (c, next) => {
  let user = c.get('user')
  if (!user) {
    const authUser = await authFromBearer(c) || await authFromSession(c)
    if (authUser) {
      c.set('user', authUser)
      user = authUser
    }
  }
  if (!user) {
    // helps clients trigger refresh
    c.header('WWW-Authenticate', 'Bearer realm="api", error="invalid_token"', { append: false })
    return c.json({ error: 'Unauthorized' }, 401)
  }
  return next()
})

/** Require one of several roles (admin always allowed) */
export const requireAnyRole = (...roles: AppUser['role'][]) =>
  createMiddleware<AppBindings>(async (c, next) => {
    let user = c.get('user')
    if (!user) {
      const authUser = await authFromBearer(c) || await authFromSession(c)
      if (authUser) {
        c.set('user', authUser)
        user = authUser
      }
    }
    if (!user) {
      c.header('WWW-Authenticate', 'Bearer realm="api", error="invalid_token"', { append: false })
      return c.json({ error: 'Unauthorized' }, 401)
    }
    if (user.role === 'admin' || roles.includes(user.role)) return next()
    return c.json({ error: 'Forbidden: insufficient role' }, 403)
  })

/** Backward-compatible single-role wrapper */
export const requireRole = (role: AppUser['role']) => requireAnyRole(role)

/** Get the authenticated user (typed) */
export function getUser(c: Context<AppBindings>): AppUser {
  const u = c.get('user')
  if (!u) throw new Error('getUser() called without an authenticated user')
  return u
}