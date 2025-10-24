import { Hono } from 'hono'
import { requireAuth, getUser } from '../middleware/auth.js'
import { db } from '../db/index.js'
import { notifications } from '../db/schema.notifications.js'
import { desc, eq, and, isNull, sql } from 'drizzle-orm'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { markRead, markAllRead } from '../services/inapp.js'
import type { AppBindings } from '../types/hono.js'

const r = new Hono<AppBindings>()
r.use('*', requireAuth)

r.get('/', async (c) => {
  const me = getUser(c)
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, me.id))
    .orderBy(desc(notifications.createdAt))
    .limit(50)
  return c.json({ items: rows })
})

// 🔧 FIXED: use Drizzle bindings instead of raw $1 params
r.get('/unread-count', async (c) => {
  const me = getUser(c)
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, me.id), isNull(notifications.readAt)))
  
  return c.json({ count: row?.count ?? 0 })
})

const markSchema = z.object({ id: z.number().int().positive() })

r.post('/mark-read', zValidator('json', markSchema), async (c) => {
  const me = getUser(c)
  const { id } = c.req.valid('json')
  await markRead(me.id, id)
  return c.json({ ok: true })
})

r.post('/mark-all-read', async (c) => {
  const me = getUser(c)
  await markAllRead(me.id)
  return c.json({ ok: true })
})

export default r