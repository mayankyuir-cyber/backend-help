// backend/src/routes/tickets.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, desc, asc, eq, ilike, inArray, gte, lte, or, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { tickets } from '../db/schema.tickets.js'
import {
  createTicketSchema,
  updateTicketSchema,
  ticketFilterSchema,
  assignTicketSchema,
} from '../validators/ticket.js'
import { requireAuth, getUser } from '../middleware/auth.js'
import {
  canAssignTicket,
  canDeleteTicket,
  canUpdateTicket,
  canViewTicket,
  isAdmin,
} from '../services/permissions.js'
import { generateNextTicketNumber, logTicketActivity } from '../services/ticket-utils.js'
import crypto from 'node:crypto'

const r = new Hono()

// Create (with retry on ticket_number conflict)
r.post(
  '/',
  requireAuth,
  zValidator('json', createTicketSchema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: 'Validation failed', issues: result.error.issues },
        400
      )
    }
  }),
  async (c) => {
    const me = getUser(c)
    const body = c.req.valid('json')
    const tenantId = null

    const MAX_RETRIES = 5
    let attempt = 0

    while (attempt < MAX_RETRIES) {
      attempt++
      const ticketNumber = await generateNextTicketNumber(db)

      try {
        const [created] = await db
          .insert(tickets)
          .values({
            tenantId,
            ticketNumber,
            title: body.title,
            description: body.description,
            priority: body.priority ?? 'medium',
            status: 'open',
            createdById: me.id,
            assignedToId: body.assignedToId ?? null,
            assignedToTeamId: body.assignedToTeamId ?? null,
            categoryId: body.categoryId ?? null,
          })
          .returning()

        if (!created) {
          return c.json({ error: 'Failed to create ticket' }, 500)
        }

        await logTicketActivity(db, {
          tenantId,
          ticketId: created.id,
          userId: me.id,
          action: 'created',
          metadata: { ticketNumber },
        })

        return c.json({ ticket: created }, 201)
      } catch (err: any) {
        // Handle duplicate ticket_number race
        const code = err?.code || err?.original?.code || err?.cause?.code
        const msg = String(err?.message ?? '')
        const isTicketNumberConflict =
          code === '23505' ||
          (msg.includes('duplicate key value') && msg.includes('ticket_number'))

        if (!isTicketNumberConflict) throw err
        if (attempt >= MAX_RETRIES) {
          return c.json(
            { error: 'Could not allocate a ticket number. Please retry.' },
            409
          )
        }
        // otherwise retry
      }
    }

    return c.json({ error: 'Unexpected error while creating ticket' }, 500)
  }
)

// List with filters/pagination + team scope + ETag
r.get('/', requireAuth, zValidator('query', ticketFilterSchema), async (c) => {
  const me = getUser(c)
  const q = c.req.valid('query')
  const tenantId = null

  // Base tenant filter
  let whereExpr: any = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`

  // Normalize alias for assigned
  const effectiveAssignedToId =
    q.assignedToId !== undefined ? q.assignedToId
    : q.assigneeId !== undefined ? q.assigneeId
    : undefined

  // Scalar/array filters
  if (q.status) {
    const statuses = Array.isArray(q.status) ? q.status : [q.status]
    whereExpr = and(whereExpr, inArray(tickets.status, statuses))
  }
  if (q.priority) {
    const priorities = Array.isArray(q.priority) ? q.priority : [q.priority]
    whereExpr = and(whereExpr, inArray(tickets.priority, priorities))
  }
  if (q.assignedToTeamId) {
    whereExpr = and(whereExpr, eq(tickets.assignedToTeamId, q.assignedToTeamId))
  }
  if (q.createdById) {
    whereExpr = and(whereExpr, eq(tickets.createdById, q.createdById))
  }
  if (q.dateFrom) whereExpr = and(whereExpr, gte(tickets.createdAt, q.dateFrom))
  if (q.dateTo) whereExpr = and(whereExpr, lte(tickets.createdAt, q.dateTo))

  if (q.search) {
    const like = `%${q.search}%`
    whereExpr = and(
      whereExpr,
      or(ilike(tickets.title, like), ilike(tickets.description, like))
    )
  }

  // Explicit assignment filters
  if (effectiveAssignedToId === null || q.unassigned === true) {
    whereExpr = and(whereExpr, sql`${tickets.assignedToId} IS NULL`)
  } else if (typeof effectiveAssignedToId === 'number') {
    whereExpr = and(whereExpr, eq(tickets.assignedToId, effectiveAssignedToId))
  }

  // Role-based scoping
  if (me.role === 'user') {
    whereExpr = and(whereExpr, eq(tickets.createdById, me.id))
  } else if (me.role === 'agent') {
    if (q.scope === 'mine' || effectiveAssignedToId === me.id) {
      whereExpr = and(whereExpr, eq(tickets.assignedToId, me.id))
    } else if (q.scope === 'team') {
      // Tickets assigned to any of this agent's active teams
      whereExpr = and(
        whereExpr,
        sql`EXISTS (
          SELECT 1
          FROM team_members tm
          WHERE tm.user_id = ${me.id}
            AND tm.is_active = TRUE
            AND tm.team_id = ${tickets.assignedToTeamId}
        )`
      )
    } else if (q.unassigned === true || effectiveAssignedToId === null) {
      whereExpr = and(whereExpr, sql`${tickets.assignedToId} IS NULL`)
    } else {
      // Default agent view: mine OR unassigned
      whereExpr = and(
        whereExpr,
        or(eq(tickets.assignedToId, me.id), sql`${tickets.assignedToId} IS NULL`)
      )
    }
  } else {
    // admin: unrestricted
  }

  const page = q.page ?? 1
  const limit = q.limit ?? 20
  const offset = (page - 1) * limit

  // Sorting
  const sortBy = q.sortBy ?? 'created'
  const sortOrder = q.sortOrder ?? 'desc'
  const isAsc = sortOrder === 'asc'
  const orderByExpr =
    sortBy === 'priority'
      ? (isAsc ? asc(tickets.priority) : desc(tickets.priority))
      : sortBy === 'updated'
      ? (isAsc ? asc(tickets.updatedAt) : desc(tickets.updatedAt))
      : (isAsc ? asc(tickets.createdAt) : desc(tickets.createdAt))

  // ETag fingerprint (count + max(updated_at) + page params)
  const countResult = await db
    .select({ count: sql<number>`count(*)`.as('count') })
    .from(tickets)
    .where(whereExpr)

  const count = countResult[0]?.count ?? 0

  const maxUpdatedResult = await db
    .select({ maxUpdatedAt: sql<Date | null>`max(${tickets.updatedAt})`.as('maxUpdatedAt') })
    .from(tickets)
    .where(whereExpr)

  const maxUpdatedAt = maxUpdatedResult[0]?.maxUpdatedAt ?? null

  const etagPayload = JSON.stringify({
    c: Number(count),
    u: maxUpdatedAt ? new Date(maxUpdatedAt).toISOString() : null,
    p: page, l: limit, sb: sortBy, so: sortOrder,
  })
  const etag = `"tix:${crypto.createHash('sha1').update(etagPayload).digest('hex')}"`

  const ifNoneMatch = c.req.header('if-none-match')
  if (ifNoneMatch && ifNoneMatch === etag) {
    return c.body(null, 304, { ETag: etag })
  }

  // Page data
  const rows = await db
    .select()
    .from(tickets)
    .where(whereExpr)
    .orderBy(orderByExpr)
    .limit(limit)
    .offset(offset)

  return c.json(
    { page, limit, total: Number(count), items: rows },
    200,
    { ETag: etag }
  )
})

// Get by ID or ticketNumber
r.get('/:id', requireAuth, async (c) => {
  const me = getUser(c)
  const idParam = c.req.param('id')
  const tenantId = null

  const byId = /^\d+$/.test(idParam)
  const whereBase = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`

  const row = await db
    .select()
    .from(tickets)
    .where(
      and(
        whereBase,
        byId ? eq(tickets.id, Number(idParam)) : eq(tickets.ticketNumber, idParam),
      ),
    )
    .limit(1)

  const ticket = row[0]
  if (!ticket) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, ticket.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  return c.json({ ticket })
})

// Update
r.patch('/:id', requireAuth, zValidator('json', updateTicketSchema), async (c) => {
  const me = getUser(c)
  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const tenantId = null

  const whereBase = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`
  const currentRows = await db
    .select()
    .from(tickets)
    .where(and(whereBase, eq(tickets.id, id)))
    .limit(1)
  const current = currentRows[0]
  if (!current) return c.json({ error: 'Not found' }, 404)
  if (!canUpdateTicket(me.role, current.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const body = c.req.valid('json')
  const updates: any = { updatedAt: new Date() }
  if (body.title !== undefined) updates.title = body.title
  if (body.description !== undefined) updates.description = body.description
  if (body.priority !== undefined) updates.priority = body.priority
  if (body.status !== undefined) {
    updates.status = body.status
    if (body.status === 'resolved') updates.resolvedAt = new Date()
    if (body.status === 'closed') updates.closedAt = new Date()
  }
  if (isAdmin(me.role)) {
    if (body.assignedToId !== undefined) updates.assignedToId = body.assignedToId
    if (body.assignedToTeamId !== undefined) updates.assignedToTeamId = body.assignedToTeamId
    if (body.categoryId !== undefined) updates.categoryId = body.categoryId
  }

  const [updated] = await db
    .update(tickets)
    .set(updates)
    .where(eq(tickets.id, id))
    .returning()

  if (body.status && body.status !== current.status) {
    await logTicketActivity(db, {
      tenantId,
      ticketId: id,
      userId: me.id,
      action: 'status_changed',
      oldValue: current.status,
      newValue: body.status,
    })
  }
  if (body.priority && body.priority !== current.priority) {
    await logTicketActivity(db, {
      tenantId,
      ticketId: id,
      userId: me.id,
      action: 'priority_changed',
      oldValue: current.priority,
      newValue: body.priority,
    })
  }

  return c.json({ ticket: updated })
})

// Assign
r.patch('/:id/assign', requireAuth, zValidator('json', assignTicketSchema), async (c) => {
  const me = getUser(c)
  if (!canAssignTicket(me.role)) return c.json({ error: 'Forbidden' }, 403)

  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const tenantId = null

  const whereBase = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`
  const currentRows = await db
    .select()
    .from(tickets)
    .where(and(whereBase, eq(tickets.id, id)))
    .limit(1)
  const current = currentRows[0]
  if (!current) return c.json({ error: 'Not found' }, 404)

  const body = c.req.valid('json')

  const [updated] = await db
    .update(tickets)
    .set({
      assignedToId: body.assignedToId ?? null,
      assignedToTeamId: body.assignedToTeamId ?? null,
      updatedAt: new Date(),
    })
    .where(eq(tickets.id, id))
    .returning()

  if (!updated) {
    return c.json({ error: 'Failed to update ticket' }, 500)
  }

  await logTicketActivity(db, {
    tenantId,
    ticketId: id,
    userId: me.id,
    action: 'assigned',
    oldValue: JSON.stringify({
      assignedToId: current.assignedToId,
      assignedToTeamId: current.assignedToTeamId,
    }),
    newValue: JSON.stringify({
      assignedToId: updated.assignedToId,
      assignedToTeamId: updated.assignedToTeamId,
    }),
  })

  return c.json({ ticket: updated })
})

// Delete
r.delete('/:id', requireAuth, async (c) => {
  const me = getUser(c)
  if (!canDeleteTicket(me.role)) return c.json({ error: 'Forbidden' }, 403)
  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)

  const res = await db
    .delete(tickets)
    .where(eq(tickets.id, id))
    .returning({ id: tickets.id })

  if (!res.length) return c.json({ error: 'Not found' }, 404)

  await logTicketActivity(db, { ticketId: id, userId: me.id, action: 'deleted' })
  return c.json({ success: true })
})

export default r