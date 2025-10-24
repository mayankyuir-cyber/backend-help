// backend/src/routes/tickets.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, desc, asc, eq, ilike, inArray, gte, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '../db/index.js'
import { tickets } from '../db/schema.tickets.js'
import { users } from '../db/schema.js'               // adjust if your Users table is elsewhere
import { teams } from '../db/schema.teams.js'         // adjust if your Teams table is elsewhere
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
import { resolveSLA, addMinutes } from '../services/sla.js'
import crypto from 'node:crypto'
import type { z } from 'zod'

// Notifications (fire-and-forget)
import {
  notifyTicketCreated,
  notifyTicketAssigned,
  notifyTicketStatusChanged,
} from '../services/notifications.js'

// Attachments
import { attachments } from '../db/schema.attachments.js'
import { linkAttachmentsSchema } from '../validators/uploads.js'

const r = new Hono()

// ---------- Create (retry on ticket_number conflict) + SLA due dates + link attachments ----------
const createTicketWithAttachmentsSchema = createTicketSchema.merge(linkAttachmentsSchema)

r.post(
  '/',
  requireAuth,
  zValidator('json', createTicketWithAttachmentsSchema, (result, c) => {
    if (!result.success) {
      return c.json({ error: 'Validation failed', issues: result.error.issues }, 400)
    }
  }),
  async (c) => {
    const me = getUser(c)
    const body = c.req.valid('json') as z.infer<typeof createTicketWithAttachmentsSchema>
    const tenantId = null

    const MAX_RETRIES = 5
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const ticketNumber = await generateNextTicketNumber(db)
      try {
        const now = new Date()
        const sla = await resolveSLA(body.categoryId ?? null)
        const responseDueAt = sla.responseMinutes > 0 ? addMinutes(now, sla.responseMinutes) : null
        const resolutionDueAt = sla.resolutionMinutes > 0 ? addMinutes(now, sla.resolutionMinutes) : null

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
            responseDueAt,
            resolutionDueAt,
          })
          .returning()

        if (!created) return c.json({ error: 'Failed to create ticket' }, 500)

        // Link uploaded attachments owned by caller and currently unlinked
        const attachmentIds = body.attachmentIds ?? []
        if (attachmentIds.length) {
          const rows = await db
            .select()
            .from(attachments)
            .where(
              and(
                inArray(attachments.id, attachmentIds),
                eq(attachments.uploadedById, me.id),
                eq(attachments.status, 'complete'),
                sql`${attachments.relatedTo} IS NULL`,
                sql`${attachments.relatedId} IS NULL`,
              )
            )
          if (rows.length) {
            await Promise.all(
              rows.map((a) =>
                db
                  .update(attachments)
                  .set({ relatedTo: 'ticket', relatedId: created.id })
                  .where(eq(attachments.id, a.id))
              )
            )
          }
        }

        await logTicketActivity(db, {
          tenantId,
          ticketId: created.id,
          userId: me.id,
          action: 'created',
          metadata: { ticketNumber, attachmentIds },
        })

        // Notifications
        try {
          const tasks: Promise<unknown>[] = [notifyTicketCreated(created.id)]
          if (created.assignedToId) tasks.push(notifyTicketAssigned(created.id, created.assignedToId))
          await Promise.allSettled(tasks)
        } catch (e) {
          console.error('ticket create notifications failed', e)
        }

        return c.json({ ticket: created }, 201)
      } catch (err: any) {
        const code = err?.code || err?.original?.code || err?.cause?.code
        const msg = String(err?.message ?? '')
        const isTicketNumberConflict =
          code === '23505' || (msg.includes('duplicate key value') && msg.includes('ticket_number'))
        if (!isTicketNumberConflict) throw err
        if (attempt === MAX_RETRIES) {
          return c.json({ error: 'Could not allocate a ticket number. Please retry.' }, 409)
        }
        // retry loop continues
      }
    }

    return c.json({ error: 'Unexpected error while creating ticket' }, 500)
  }
)

// ---------- List with filters/pagination + role scoping + ETag ----------
r.get('/', requireAuth, zValidator('query', ticketFilterSchema), async (c) => {
  const me = getUser(c)
  const q = c.req.valid('query')
  const tenantId = null

  // Base tenant filter
  let whereExpr: any = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`

  // Normalize assignment filter: supports number | 'null' | null | undefined
  const effectiveAssignedToId =
    q.assignedToId !== undefined ? q.assignedToId
      : q.assigneeId !== undefined ? q.assigneeId
      : undefined

  // Status / priority filters (scalar or array)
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

  // Date range (ISO string -> Date)
  if (q.dateFrom) whereExpr = and(whereExpr, gte(tickets.createdAt, new Date(q.dateFrom)))
  if (q.dateTo) whereExpr = and(whereExpr, lte(tickets.createdAt, new Date(q.dateTo)))

  // Search term: prefer q, fall back to search
  const term = q.q ?? q.search
  if (term) {
    const like = `%${term}%`
    whereExpr = and(whereExpr, or(ilike(tickets.title, like), ilike(tickets.description, like)))
  }

  // Explicit assignment filters
  if (effectiveAssignedToId === null || effectiveAssignedToId === 'null' || q.unassigned === true) {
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
    } else if (q.unassigned === true || effectiveAssignedToId === null || effectiveAssignedToId === 'null') {
      whereExpr = and(whereExpr, sql`${tickets.assignedToId} IS NULL`)
    } else {
      // Default agent view: mine OR unassigned
      whereExpr = and(whereExpr, or(eq(tickets.assignedToId, me.id), sql`${tickets.assignedToId} IS NULL`))
    }
  } // admin: unrestricted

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

  // ETag fingerprint (count + max(updatedAt) + paging/sort hash)
  const countResult = await db
    .select({ count: sql<number>`count(*)::int`.as('count') })
    .from(tickets)
    .where(whereExpr)
  
  const count = countResult[0]?.count ?? 0

  const maxResult = await db
    .select({ maxUpdatedAt: sql<Date | null>`max(${tickets.updatedAt})`.as('maxUpdatedAt') })
    .from(tickets)
    .where(whereExpr)
  
  const maxUpdatedAt = maxResult[0]?.maxUpdatedAt ?? null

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

  // Page data with joined names (creator, assigned, team)
  const creator = alias(users, 'creator')
  const assigned = alias(users, 'assigned')
  const team = alias(teams, 'team')

  const rows = await db
    .select({
      id: tickets.id,
      tenantId: tickets.tenantId,
      ticketNumber: tickets.ticketNumber,
      title: tickets.title,
      description: tickets.description,
      status: tickets.status,
      priority: tickets.priority,
      createdById: tickets.createdById,
      assignedToId: tickets.assignedToId,
      assignedToTeamId: tickets.assignedToTeamId,
      categoryId: tickets.categoryId,
      firstResponseAt: tickets.firstResponseAt,
      resolvedAt: tickets.resolvedAt,
      closedAt: tickets.closedAt,
      responseDueAt: (tickets as any).responseDueAt,
      resolutionDueAt: (tickets as any).resolutionDueAt,
      createdAt: tickets.createdAt,
      updatedAt: tickets.updatedAt,

      creatorId: creator.id,
      creatorName: creator.name,
      creatorEmail: creator.email,

      assignedId: assigned.id,
      assignedName: assigned.name,
      assignedEmail: assigned.email,

      teamId: team.id,
      teamName: (team as any).name,
      teamEmail: (team as any).email,
    })
    .from(tickets)
    .leftJoin(creator, eq(creator.id, tickets.createdById))
    .leftJoin(assigned, eq(assigned.id, tickets.assignedToId))
    .leftJoin(team, eq(team.id, tickets.assignedToTeamId))
    .where(whereExpr)
    .orderBy(orderByExpr)
    .limit(limit)
    .offset(offset)

  const items = rows.map((r) => ({
    id: r.id,
    tenantId: r.tenantId,
    ticketNumber: r.ticketNumber,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    createdById: r.createdById,
    assignedToId: r.assignedToId,
    assignedToTeamId: r.assignedToTeamId,
    categoryId: r.categoryId,
    firstResponseAt: r.firstResponseAt,
    resolvedAt: r.resolvedAt,
    closedAt: r.closedAt,
    responseDueAt: r.responseDueAt ?? null,
    resolutionDueAt: r.resolutionDueAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    user: {
      id: r.creatorId,
      name: r.creatorName,
      email: r.creatorEmail,
    },
    assignedUser: r.assignedId
      ? { id: r.assignedId, name: r.assignedName, email: r.assignedEmail }
      : null,
    team: r.teamId
      ? { id: r.teamId, name: r.teamName ?? null, email: r.teamEmail ?? null }
      : null,
  }))

  return c.json({ page, limit, total: Number(count), items }, 200, { ETag: etag })
})

// ---------- Get by ID or ticketNumber (+ attachments metadata) ----------
r.get('/:id', requireAuth, async (c) => {
  const me = getUser(c)
  const idParam = c.req.param('id')
  const tenantId = null

  const byId = /^\d+$/.test(idParam)
  const whereBase = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`

  const creator = alias(users, 'creator')
  const assigned = alias(users, 'assigned')
  const team = alias(teams, 'team')

  const rows = await db
    .select({
      id: tickets.id,
      tenantId: tickets.tenantId,
      ticketNumber: tickets.ticketNumber,
      title: tickets.title,
      description: tickets.description,
      status: tickets.status,
      priority: tickets.priority,
      createdById: tickets.createdById,
      assignedToId: tickets.assignedToId,
      assignedToTeamId: tickets.assignedToTeamId,
      categoryId: tickets.categoryId,
      firstResponseAt: tickets.firstResponseAt,
      resolvedAt: tickets.resolvedAt,
      closedAt: tickets.closedAt,
      responseDueAt: (tickets as any).responseDueAt,
      resolutionDueAt: (tickets as any).resolutionDueAt,
      createdAt: tickets.createdAt,
      updatedAt: tickets.updatedAt,

      creatorId: creator.id,
      creatorName: creator.name,
      creatorEmail: creator.email,

      assignedId: assigned.id,
      assignedName: assigned.name,
      assignedEmail: assigned.email,

      teamId: team.id,
      teamName: (team as any).name,
      teamEmail: (team as any).email,
    })
    .from(tickets)
    .leftJoin(creator, eq(creator.id, tickets.createdById))
    .leftJoin(assigned, eq(assigned.id, tickets.assignedToId))
    .leftJoin(team, eq(team.id, tickets.assignedToTeamId))
    .where(and(whereBase, byId ? eq(tickets.id, Number(idParam)) : eq(tickets.ticketNumber, idParam)))
    .limit(1)

  const row = rows[0]
  if (!row) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, row.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const att = await db
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      fileSize: attachments.fileSize,
      status: attachments.status,
    })
    .from(attachments)
    .where(and(eq(attachments.relatedTo, 'ticket'), eq(attachments.relatedId, row.id)))

  const ticket = {
    id: row.id,
    tenantId: row.tenantId,
    ticketNumber: row.ticketNumber,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    createdById: row.createdById,
    assignedToId: row.assignedToId,
    assignedToTeamId: row.assignedToTeamId,
    categoryId: row.categoryId,
    firstResponseAt: row.firstResponseAt,
    resolvedAt: row.resolvedAt,
    closedAt: row.closedAt,
    responseDueAt: row.responseDueAt ?? null,
    resolutionDueAt: row.resolutionDueAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    user: { id: row.creatorId, name: row.creatorName, email: row.creatorEmail },
    assignedUser: row.assignedId ? { id: row.assignedId, name: row.assignedName, email: row.assignedEmail } : null,
    team: row.teamId ? { id: row.teamId, name: row.teamName ?? null, email: row.teamEmail ?? null } : null,
    attachments: att.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mimeType: a.mimeType,
      fileSize: a.fileSize,
      status: a.status,
    })),
  }

  return c.json({ ticket })
})

// ---------- Update (status/priority + admin-only fields + SLA recompute on category change) ----------
r.patch('/:id', requireAuth, zValidator('json', updateTicketSchema), async (c) => {
  const me = getUser(c)
  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const tenantId = null

  const whereBase = tenantId ? eq(tickets.tenantId, tenantId) : sql`true`
  const currentRows = await db.select().from(tickets).where(and(whereBase, eq(tickets.id, id))).limit(1)
  const current = currentRows[0]
  if (!current) return c.json({ error: 'Not found' }, 404)
  if (!canUpdateTicket(me.role, current.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const body = c.req.valid('json')
  const updates: any = { updatedAt: new Date() }

  const oldStatus = current.status
  const oldPriority = current.priority

  if (body.title !== undefined) updates.title = body.title
  if (body.description !== undefined) updates.description = body.description
  if (body.priority !== undefined) updates.priority = body.priority

  if (body.status !== undefined) {
    updates.status = body.status
    const now = new Date()
    if (body.status === 'resolved') {
      updates.resolvedAt = now
      if ((current as any).resolutionDueAt && now > new Date((current as any).resolutionDueAt)) {
        (updates as any).slaResolutionBreachedAt = now
      }
    }
    if (body.status === 'closed') {
      updates.closedAt = now
      if ((current as any).resolutionDueAt && now > new Date((current as any).resolutionDueAt)) {
        (updates as any).slaResolutionBreachedAt = now
      }
    }
  }

  if (isAdmin(me.role)) {
    if (body.assignedToId !== undefined) updates.assignedToId = body.assignedToId
    if (body.assignedToTeamId !== undefined) updates.assignedToTeamId = body.assignedToTeamId

    if (body.categoryId !== undefined) {
      updates.categoryId = body.categoryId
      const stillActive = current.status !== 'resolved' && current.status !== 'closed'
      if (stillActive) {
        const sla2 = await resolveSLA(body.categoryId ?? null)
        const base = new Date()
        updates.responseDueAt = sla2.responseMinutes > 0 ? addMinutes(base, sla2.responseMinutes) : null
        updates.resolutionDueAt = sla2.resolutionMinutes > 0 ? addMinutes(base, sla2.resolutionMinutes) : null
      }
    }
  }

  const [updated] = await db.update(tickets).set(updates).where(eq(tickets.id, id)).returning()

  if (body.status && body.status !== oldStatus) {
    await logTicketActivity(db, {
      tenantId,
      ticketId: id,
      userId: me.id,
      action: 'status_changed',
      oldValue: oldStatus,
      newValue: body.status,
    })
    try {
      await notifyTicketStatusChanged(id, oldStatus, body.status)
    } catch (e) {
      console.error('notifyTicketStatusChanged failed', e)
    }
  }
  if (body.priority && body.priority !== oldPriority) {
    await logTicketActivity(db, {
      tenantId,
      ticketId: id,
      userId: me.id,
      action: 'priority_changed',
      oldValue: oldPriority,
      newValue: body.priority,
    })
  }

  return c.json({ ticket: updated })
})

// ---------- Assign (agent/admin) ----------
r.patch('/:id/assign', requireAuth, zValidator('json', assignTicketSchema), async (c) => {
  const me = getUser(c)
  if (!canAssignTicket(me.role)) return c.json({ error: 'Forbidden' }, 403)

  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const tenantId = null

  const currentRows = await db.select().from(tickets).where(eq(tickets.id, id)).limit(1)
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

  if (!updated) return c.json({ error: 'Failed to update ticket' }, 500)

  await logTicketActivity(db, {
    tenantId,
    ticketId: id,
    userId: me.id,
    action: 'assigned',
    oldValue: JSON.stringify({ assignedToId: current.assignedToId, assignedToTeamId: current.assignedToTeamId }),
    newValue: JSON.stringify({ assignedToId: updated.assignedToId, assignedToTeamId: updated.assignedToTeamId }),
  })

  if (updated.assignedToId && updated.assignedToId !== current.assignedToId) {
    try {
      await notifyTicketAssigned(id, updated.assignedToId)
    } catch (e) {
      console.error('notifyTicketAssigned failed', e)
    }
  }

  return c.json({ ticket: updated })
})

// ---------- Delete ----------
r.delete('/:id', requireAuth, async (c) => {
  const me = getUser(c)
  if (!canDeleteTicket(me.role)) return c.json({ error: 'Forbidden' }, 403)
  const id = Number(c.req.param('id'))
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)

  const res = await db.delete(tickets).where(eq(tickets.id, id)).returning({ id: tickets.id })
  if (!res.length) return c.json({ error: 'Not found' }, 404)

  await logTicketActivity(db, { ticketId: id, userId: me.id, action: 'deleted' })
  return c.json({ success: true })
})

export default r