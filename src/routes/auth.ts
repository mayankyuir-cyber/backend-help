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

const r = new Hono()

r.post('/register', zValidator('json', registerSchema), async (c) => {
  const { email, name, password } = c.req.valid('json')

  const existing = await db.select().from(users).where(eq(users.email, email))
  if (existing.length) return c.json({ error: 'Email already in use' }, 409)

  const passwordHash = await hashPassword(password)

  const rows = await db
    .insert(users)
    .values({ email, name, passwordHash, role: 'user' })
    .returning({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    })

  const created = rows[0]
  if (!created) {
    // Extremely unlikely, but keeps TS happy and handles edge cases
    return c.json({ error: 'Failed to create user' }, 500)
  }

  return c.json({ ok: true, user: created }, 201)
})

r.post('/login', zValidator('json', loginSchema), async (c) => {
  const { email, password } = c.req.valid('json')
  const [u] = await db.select().from(users).where(eq(users.email, email))
  if (!u) return c.json({ error: 'Invalid credentials' }, 401)

  const ok = await verifyPassword(password, u.passwordHash)
  if (!ok) return c.json({ error: 'Invalid credentials' }, 401)

  await createSession(c, u.id) // sets httpOnly cookie
  const token = signAccess({ sub: u.id, role: u.role as any }, '30m')

  return c.json({
    token,
    user: { id: u.id, email: u.email, name: u.name, role: u.role },
  })
})

// silent restore: if cookie session exists, mint a fresh access token
r.post('/refresh', async (c) => {
  const sess = await readSession(c)
  if (!sess) return c.json({ error: 'No session' }, 401)

  const [u] = await db.select().from(users).where(eq(users.id, sess.userId))
  if (!u) return c.json({ error: 'User not found' }, 404)

  const token = signAccess({ sub: u.id, role: u.role as any }, '30m')
  return c.json({
    token,
    user: { id: u.id, email: u.email, name: u.name, role: u.role },
  })
})

r.get('/me', requireAuth, (c) => {
  const me = getUser(c)
  return c.json({ me })
})

r.post('/logout', async (c) => {
  await destroySession(c) // clear cookie + DB
  return c.json({ ok: true })
})

export default r
