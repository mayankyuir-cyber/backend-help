import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import { getAllSettings, updateSettings } from '../services/settings.js'
import { updateSettingsBodySchema } from '../validators/settings.js'
import { db } from '../db/index.js'
import { settingsAudit } from '../db/schema.settings.js'
import { desc } from 'drizzle-orm'
import type { AppBindings } from '../types/hono.js'

export const settingsRoute = new Hono<AppBindings>()

// Admin-only for all handlers here
settingsRoute.use('*', requireAuth, requireRole('admin'))

// GET current settings map
settingsRoute.get('/', async (c) => {
  const all = await getAllSettings()
  return c.json(all)
})

// PATCH settings (idempotent; returns full map)
settingsRoute.patch('/', zValidator('json', updateSettingsBodySchema), async (c) => {
  const body = c.req.valid('json')
  const user = getUser(c)

  const result = await updateSettings(body, user.id)

  // FE expects just the map:
  //   onSuccess: setForm(updated)  (already handled)
  // Provide updatedCount as a header for debugging if needed.
  c.header('X-Updated-Count', String(result.updatedCount ?? 0))
  return c.json(result.settings)
})

// GET latest audit rows
settingsRoute.get('/audit', async (c) => {
  const url = new URL(c.req.url)
  const raw = url.searchParams.get('limit')
  let limit = Number(raw)
  if (!Number.isFinite(limit) || limit <= 0) limit = 50
  if (limit > 200) limit = 200

  const rows = await db
    .select()
    .from(settingsAudit)
    .orderBy(desc(settingsAudit.changedAt))
    .limit(limit)

  return c.json({ items: rows })
})