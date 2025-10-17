import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import bcrypt from 'bcryptjs'
import { db } from '../db/index.js'
import { users } from '../db/schema.js' // adjust if different
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import { createUserSchema, updateUserSchema } from '../validators/admin-user.js'
import { eq, ilike, or, sql, desc } from 'drizzle-orm'
import { sendWelcomeEmail } from '../services/mailer.js'
const r = new Hono()
function makePasswordFrom(name: string, role: string) {
  const username = ((name || '').trim().split(/\s+/)[0] ?? '').toLowerCase()
  return `${username}@armdesk${role}`
}
// CREATE
r.post(
  '/',
  requireAuth, requireRole('admin'),
  zValidator('json', createUserSchema),
  async (c) => {
    const body = c.req.valid('json')
    const existing = await db.select().from(users).where(eq(users.email, body.email)).limit(1)
    if (existing.length) return c.json({ error: 'Email already exists' }, 409)
    const rawPassword = makePasswordFrom(body.name, body.role)
    const passwordHash = await bcrypt.hash(rawPassword, 10)
    const [created] = await db.insert(users).values({
      name: body.name,
      email: body.email,
      role: body.role,
      passwordHash, // adjust column name
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any).returning()

    if (!created) {
      return c.json({ error: 'Failed to create user' }, 500)
    }

    // Send welcome email (non-fatal)
    const mail = await sendWelcomeEmail({
      to: created.email,
      name: created.name ?? created.email,
      role: created.role as any,
      email: created.email,
      password: rawPassword,
    })
    return c.json({
      user: created,
      passwordPlaintext: rawPassword, // show once; DO NOT log server-side
      email: { sent: mail.ok, previewUrl: mail.previewUrl ?? null },
    }, 201)
  }
)
// LIST
r.get(
  '/',
  requireAuth, requireRole('admin'),
  async (c) => {
    const q = c.req.query('q')?.trim() ?? ''
    const page = Number(c.req.query('page') ?? 1)
    const limit = Math.min(Number(c.req.query('limit') ?? 20), 100)
    const offset = (page - 1) * limit
    const where = q
      ? or(ilike(users.name, `%${q}%`), ilike(users.email, `%${q}%`))
      : sql`true`
    const rows = await db.select().from(users).where(where)
      .orderBy(desc(users.createdAt)).limit(limit).offset(offset)
    const countResult = await db.select({ count: sql<number>`count(*)` }).from(users).where(where)
    const count = (countResult[0] as any)?.count ?? 0
    return c.json({ items: rows, page, limit, total: Number(count) })
  }
)
// UPDATE (role / isActive / optional name/email)
r.patch(
  '/:id',
  requireAuth, requireRole('admin'),
  zValidator('json', updateUserSchema),
  async (c) => {
    const me = getUser(c)
    const id = Number(c.req.param('id'))
    if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
    const patch = c.req.valid('json')
    // Prevent locking yourself out accidentally:
    if (me.id === id && patch.role && patch.role !== 'admin') {
      return c.json({ error: 'You cannot change your own role from admin here.' }, 400)
    }
    const [updated] = await db.update(users)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning()
    if (!updated) return c.json({ error: 'Not found' }, 404)
    return c.json({ user: updated })
  }
)
// DELETE
r.delete(
  '/:id',
  requireAuth, requireRole('admin'),
  async (c) => {
    const me = getUser(c)
    const id = Number(c.req.param('id'))
    if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
    if (me.id === id) {
      return c.json({ error: 'You cannot delete your own account.' }, 400)
    }
    const res = await db.delete(users).where(eq(users.id, id)).returning({ id: users.id })
    if (!res.length) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true })
  }
)
export default r