// backend/src/routes/ticket-categories.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { ticketCategories } from '../db/schema.ticketCategories.js'
import { tickets } from '../db/schema.tickets.js'
import { createTicketCategorySchema, updateTicketCategorySchema } from '../validators/ticket-category.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { eq, sql } from 'drizzle-orm'

const r = new Hono()

// -----------------------------------------------------------------------------
// PUBLIC: List all categories with ticket counts (for New Ticket page, admin UI)
// -----------------------------------------------------------------------------
r.get('/', async (c) => {
  const rows = await db.execute<{
    id: number
    name: string
    // slug removed
    description: string | null
    // icon removed
    order: number | null
    defaultPriority: 'low' | 'medium' | 'high' | 'urgent' | null
    slaResponseTime: number | null
    slaResolutionTime: number | null
    ticketCount: string | null
  }>(sql`
    SELECT
      tc.id,
      tc.name,
      -- tc.slug, -- removed
      tc.description,
      -- tc.icon, -- removed
      tc."order",
      tc.default_priority     AS "defaultPriority",
      tc.sla_response_time    AS "slaResponseTime",
      tc.sla_resolution_time  AS "slaResolutionTime",
      COALESCE(COUNT(t.id), 0)::text AS "ticketCount"
    FROM ticket_categories tc
    LEFT JOIN tickets t ON t.category_id = tc.id
    GROUP BY
      tc.id, tc.name, tc.description, tc."order",
      tc.default_priority, tc.sla_response_time, tc.sla_resolution_time
    ORDER BY COALESCE(tc."order", 9999), tc.name
  `)

  const items = rows.rows.map((r) => ({
    id: r.id,
    name: r.name,
    // slug: r.slug, // removed
    description: r.description,
    // icon: r.icon, // removed
    order: r.order,
    defaultPriority: r.defaultPriority,
    slaResponseTime: r.slaResponseTime,
    slaResolutionTime: r.slaResolutionTime,
    ticketCount: Number(r.ticketCount ?? 0),
  }))

  return c.json({ items })
})

// -----------------------------------------------------------------------------
// ADMIN: Create
// -----------------------------------------------------------------------------
r.post(
  '/',
  requireAuth,
  requireRole('admin'),
  zValidator('json', createTicketCategorySchema),
  async (c) => {
    const body = c.req.valid('json')
    const [created] = await db
      .insert(ticketCategories)
      .values({
        name: body.name,
        description: body.description ?? null,
        defaultPriority: body.defaultPriority ?? 'medium',
        slaResponseTime: body.slaResponseTimeMins ?? null,
        slaResolutionTime: body.slaResolutionTimeMins ?? null,
      })
      .returning()
    return c.json({ category: created }, 201)
  }
)

// -----------------------------------------------------------------------------
// PUBLIC/ADMIN: Get single
// -----------------------------------------------------------------------------
r.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)

  const rows = await db
    .select()
    .from(ticketCategories)
    .where(eq(ticketCategories.id, id))
    .limit(1)

  if (!rows[0]) return c.json({ error: 'Not found' }, 404)
  return c.json({ category: rows[0] })
})

// -----------------------------------------------------------------------------
// ADMIN: Update
// -----------------------------------------------------------------------------
r.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  zValidator('json', updateTicketCategorySchema),
  async (c) => {
    const id = Number(c.req.param('id'))
    if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)

    const patch = c.req.valid('json')
    const [updated] = await db
      .update(ticketCategories)
      .set({
        name: patch.name,
        description: patch.description,
        defaultPriority: patch.defaultPriority,
        slaResponseTime: patch.slaResponseTimeMins,
        slaResolutionTime: patch.slaResolutionTimeMins,
      })
      .where(eq(ticketCategories.id, id))
      .returning()

    if (!updated) return c.json({ error: 'Not found' }, 404)
    return c.json({ category: updated })
  }
)

// -----------------------------------------------------------------------------
// ADMIN: Delete (guard if tickets exist)
// -----------------------------------------------------------------------------
r.delete(
  '/:id',
  requireAuth,
  requireRole('admin'),
  async (c) => {
    const id = Number(c.req.param('id'))
    if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)

    // Block deletion if any tickets use this category
    const countResult = await db
      .select({ cnt: sql<number>`count(*)`.as('cnt') })
      .from(tickets)
      .where(eq(tickets.categoryId, id))

    const cnt = (countResult[0] as any)?.cnt ?? 0

    if (Number(cnt) > 0) {
      return c.json(
        { error: 'Category has tickets and cannot be deleted. Reassign or remove tickets first.' },
        409
      )
    }

    const res = await db
      .delete(ticketCategories)
      .where(eq(ticketCategories.id, id))
      .returning({ id: ticketCategories.id })

    if (!res.length) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true })
  }
)

export default r