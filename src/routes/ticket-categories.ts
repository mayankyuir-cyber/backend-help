// backend/src/routes/ticket-categories.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { ticketCategories } from '../db/schema.ticketCategories.js'
import { tickets } from '../db/schema.tickets.js'
import { createTicketCategorySchema, updateTicketCategorySchema } from '../validators/ticket-category.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { asc, eq, sql } from 'drizzle-orm'

const r = new Hono()

// -----------------------------------------------------------------------------
// PUBLIC: List all categories with ticket counts (for New Ticket page, admin UI)
// -----------------------------------------------------------------------------
r.get('/', async (c) => {
  const rows = await db
    .select({
      id: ticketCategories.id,
      name: ticketCategories.name,
      description: ticketCategories.description,
      defaultPriority: ticketCategories.defaultPriority,
      slaResponseTime: ticketCategories.slaResponseTime,
      slaResolutionTime: ticketCategories.slaResolutionTime,
      // ensure number type on the way out
      ticketCount: sql<number>`COALESCE(COUNT(${tickets.id}), 0)`,
    })
    .from(ticketCategories)
    .leftJoin(tickets, eq(tickets.categoryId, ticketCategories.id))
    .groupBy(
      ticketCategories.id,
      ticketCategories.name,
      ticketCategories.description,
      ticketCategories.defaultPriority,
      ticketCategories.slaResponseTime,
      ticketCategories.slaResolutionTime,
    )
    // No "order" column — sort by name
    .orderBy(asc(ticketCategories.name))

  return c.json({ items: rows })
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
    const [countRow] = await db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(tickets)
      .where(eq(tickets.categoryId, id))

    const cnt = Number(countRow?.cnt ?? 0)
    if (cnt > 0) {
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
