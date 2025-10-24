// backend/src/routes/users.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import z from 'zod'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { eq, asc } from 'drizzle-orm'

// If your API requires auth here, add: import { requireAuth } from '../middleware/auth.js'

const r = new Hono()

// GET /api/users?role=agent | admin | user
r.get(
  '/',
  // requireAuth, // ← uncomment if you want this protected
  zValidator(
    'query',
    z.object({
      role: z.enum(['admin', 'agent', 'user']).optional(),
    })
  ),
  async (c) => {
    const { role } = c.req.valid('query')

    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
      })
      .from(users)
      .where(role ? eq(users.role, role) : undefined as any)
      .orderBy(asc(users.name))

    return c.json({ items: rows })
  }
)

export default r
