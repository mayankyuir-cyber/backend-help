import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { requireAuth, getUser } from '../middleware/auth.js'
import { db } from '../db/index.js'
import { userNotificationPrefs } from '../db/schema.notificationPrefs.js'
import { updateMyNotificationPrefsSchema } from '../validators/notifications.js'
import { eq } from 'drizzle-orm'
import type { AppBindings } from '../types/hono.js'

const r = new Hono<AppBindings>()

// All endpoints require auth
r.use('*', requireAuth)

/**
 * GET /api/notifications/prefs/me
 * Returns current user's prefs; if absent, returns defaults (not persisted).
 */
r.get('/prefs/me', async (c) => {
  const me = getUser(c)
  const [row] = await db.select().from(userNotificationPrefs).where(eq(userNotificationPrefs.userId, me.id))
  if (!row) {
    return c.json({
      prefs: {
        onTicketCreated: true,
        onTicketAssigned: true,
        onTicketComment: true,
        onTicketStatusChanged: true,
        // digestDaily: false,
      },
      isDefault: true,
    })
  }
  return c.json({ prefs: row, isDefault: false })
})

/**
 * PATCH /api/notifications/prefs/me
 * Upserts user's preferences.
 */
r.patch('/prefs/me', zValidator('json', updateMyNotificationPrefsSchema), async (c) => {
  const me = getUser(c)
  const body = c.req.valid('json')

  // Upsert (Postgres 15+ upsert alternative via merge-on-conflict if you prefer)
  const [existing] = await db.select().from(userNotificationPrefs).where(eq(userNotificationPrefs.userId, me.id))

  if (!existing) {
    const inserted = await db
      .insert(userNotificationPrefs)
      .values({ userId: me.id, ...body })
      .returning()
    return c.json({ prefs: inserted[0] })
  }

  const updated = await db
    .update(userNotificationPrefs)
    .set({ ...existing, ...body, updatedAt: new Date() })
    .where(eq(userNotificationPrefs.userId, me.id))
    .returning()
  return c.json({ prefs: updated[0] })
})

export default r
