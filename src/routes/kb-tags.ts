import { Hono } from 'hono'
import { db } from '../db/index.js'
import { tags } from '../db/schema.js'
import { eq, asc } from 'drizzle-orm'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { requireAuth, requireRole, withAuthIfPresent } from '../middleware/auth.js'

export const kbTags = new Hono()

// public list (for UI)
kbTags.get('/', withAuthIfPresent, async (c) => {
  const rows = await db.select().from(tags).orderBy(asc(tags.name))
  return c.json({ tags: rows })
})

// admin create (optional: add to sidebar later)
kbTags.post(
  '/',
  requireAuth,
  requireRole('admin'),
  zValidator('json', z.object({ name: z.string().min(1).max(50) })),
  async (c) => {
    const { name } = c.req.valid('json')
    const [created] = await db.insert(tags).values({ name }).onConflictDoNothing().returning()
    return c.json({ tag: created }, 201)
  },
)
export default kbTags
