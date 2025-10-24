import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { registerSchema, loginSchema } from '../validators/auth.js'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { eq } from 'drizzle-orm'
import { hashPassword, verifyPassword } from '../lib/password.js'
import { signAccess } from '../lib/jwt.js'
import { requireAuth, getUser } from '../middleware/auth.js'
import { createSession, readSession, destroySession } from '../lib/session.js'
import { bruteForceGuard } from '../middleware/bruteForce.js'
import type { AppBindings } from '../types/hono.js'

const r = new Hono<AppBindings>()

/** Normalize email to avoid duplicates & login mismatches */
function normalizeEmail(e: string) {
  return e.trim().toLowerCase()
}

/** Shared error helpers (consistent envelope) */
function badRequest(c: any, msg = 'Invalid request') {
  return c.json({ error: msg }, 400)
}

function unauthorized(c: any) {
  // generic message to avoid info disclosure
  return c.json({ error: 'Invalid email or password' }, 401)
}

function conflict(c: any, msg = 'Conflict') {
  return c.json({ error: msg }, 409)
}

function serverError(c: any, msg = 'Internal Server Error') {
  return c.json({ error: msg }, 500)
}

/**
 * A simple middleware that accepts requests with no JSON body gracefully.
 * It won't throw on empty/malformed body; just continues.
 */
const allowEmptyBody = async (c: any, next: any) => {
  try {
    const ct = c.req.header('content-type') || ''
    if (ct.includes('application/json')) {
      await c.req.json().catch(() => ({}))
    }
  } catch {
    // ignore
  }
  await next()
}

/**
 * POST /api/auth/register
 * - creates a user (role defaults to "user")
 * - DOES NOT auto-login
 */
r.post('/register', zValidator('json', registerSchema), async (c) => {
  const { email, name, password } = c.req.valid('json')
  const normEmail = normalizeEmail(email)

  // Check existing (best-effort; still guard for race on insert)
  const existing = await db.select().from(users).where(eq(users.email, normEmail))
  if (existing.length) return conflict(c, 'Email already in use')

  const passwordHash = await hashPassword(password)

  try {
    const rows = await db
      .insert(users)
      .values({ email: normEmail, name, passwordHash, role: 'user' })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
      })

    const created = rows[0]
    if (!created) return serverError(c, 'Failed to create user')

    return c.json({ user: created }, 201)
  } catch (e: any) {
    // In case of a unique constraint race on users.email
    if (String(e?.message || '').toLowerCase().includes('unique')) {
      return conflict(c, 'Email already in use')
    }
    console.error('[register] unexpected error:', e)
    return serverError(c)
  }
})

/**
 * POST /api/auth/login
 * - brute-force guard applied
 * - verifies credentials
 * - creates DB session + httpOnly cookie
 * - returns short-lived access token (30m) and user
 */
r.post(
  '/login',
  bruteForceGuard({ maxAttempts: 5, windowMs: 10 * 60 * 1000, lockoutMs: 10 * 60 * 1000 }),
  zValidator('json', loginSchema),
  async (c) => {
    const { email, password } = c.req.valid('json')
    const normEmail = normalizeEmail(email)

    // Always use generic error for failures; signal guard on failure
    const [u] = await db.select().from(users).where(eq(users.email, normEmail))
    if (!u) {
      c.set('authFailed', true)
      return unauthorized(c)
    }

    const ok = await verifyPassword(password, u.passwordHash)
    if (!ok) {
      c.set('authFailed', true)
      return unauthorized(c)
    }

    await createSession(c, u.id) // sets httpOnly cookie with secure flags per env
    const token = signAccess({ sub: u.id, role: u.role as any }, '30m')

    return c.json({
      token,
      user: { id: u.id, email: u.email, name: u.name, role: u.role },
    })
  }
)

/**
 * POST /api/auth/refresh
 * - lightly rate-limited
 * - reads current session cookie; issues fresh access token
 */
r.post(
  '/refresh',
  bruteForceGuard({ maxAttempts: 20, windowMs: 10 * 60 * 1000, lockoutMs: 2 * 60 * 1000 }),
  allowEmptyBody,
  async (c) => {
    const sess = await readSession(c)
    if (!sess) return c.json({ error: 'No session' }, 401)

    const [u] = await db.select().from(users).where(eq(users.id, sess.userId))
    if (!u) return c.json({ error: 'User not found' }, 404)

    const token = signAccess({ sub: u.id, role: u.role as any }, '30m')

    return c.json({
      token,
      user: { id: u.id, email: u.email, name: u.name, role: u.role },
    })
  }
)

/**
 * GET /api/auth/me
 * - requires auth (via Bearer or session)
 * - returns { user }
 */
r.get('/me', requireAuth, (c) => {
  const user = getUser(c)
  return c.json({ user })
})

/**
 * POST /api/auth/logout
 * - clears cookie + DB session
 */
r.post('/logout', allowEmptyBody, async (c) => {
  await destroySession(c)
  return c.json({ ok: true })
})

export default r