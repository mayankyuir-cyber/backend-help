import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { tickets, ticketComments } from '../db/schema.tickets.js'
import { addCommentSchema } from '../validators/ticket.js'
import { requireAuth, getUser } from '../middleware/auth.js'
import { canCreateInternalNote, canEditOrDeleteComment, canViewTicket } from '../services/permissions.js'
import { logTicketActivity } from '../services/ticket-utils.js'

const r = new Hono()

r.post('/:id/comments', requireAuth, zValidator('json', addCommentSchema), async c => {
  const me = getUser(c)
  const ticketId = Number(c.req.param('id'))
  if (Number.isNaN(ticketId)) return c.json({ error: 'Invalid id' }, 400)
  const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
  if (!t) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const body = c.req.valid('json')
  if (body.isInternal && !canCreateInternalNote(me.role)) return c.json({ error: 'Forbidden' }, 403)

  const [created] = await db.insert(ticketComments).values({
    tenantId: null, ticketId, userId: me.id, comment: body.comment, isInternal: body.isInternal ?? false
  }).returning()

  if (!t.firstResponseAt && me.role !== 'user') {
    await db.update(tickets).set({ firstResponseAt: new Date(), updatedAt: new Date() }).where(eq(tickets.id, ticketId))
  } else {
    await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticketId))
  }

  await logTicketActivity(db, { ticketId, userId: me.id, action: 'commented', metadata: { isInternal: body.isInternal ?? false } })
  return c.json({ comment: created }, 201)
})

r.get('/:id/comments', requireAuth, async c => {
  const me = getUser(c)
  const ticketId = Number(c.req.param('id'))
  if (Number.isNaN(ticketId)) return c.json({ error: 'Invalid id' }, 400)
  const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
  if (!t) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const rows = await db.query.ticketComments.findMany({
    where: (me.role === 'user' ? and(eq(ticketComments.ticketId, ticketId), eq(ticketComments.isInternal, false)) : eq(ticketComments.ticketId, ticketId)) as any,
    orderBy: (tbl, { asc }) => [asc(tbl.createdAt)],
  })
  return c.json({ comments: rows })
})

r.patch('/:id/comments/:commentId', requireAuth, zValidator('json', addCommentSchema.pick({ comment: true })), async c => {
  const me = getUser(c)
  const ticketId = Number(c.req.param('id'))
  const commentId = Number(c.req.param('commentId'))
  if (Number.isNaN(ticketId) || Number.isNaN(commentId)) return c.json({ error: 'Invalid id' }, 400)

  const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
  if (!t) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const existing = await db.query.ticketComments.findFirst({
    where: and(eq(ticketComments.id, commentId), eq(ticketComments.ticketId, ticketId)) as any
  })
  if (!existing) return c.json({ error: 'Not found' }, 404)
  if (!canEditOrDeleteComment(me.role, existing.userId, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const body = c.req.valid('json')
  const [updated] = await db.update(ticketComments).set({ comment: body.comment, updatedAt: new Date() }).where(eq(ticketComments.id, commentId)).returning()
  await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticketId))
  await logTicketActivity(db, { ticketId, userId: me.id, action: 'comment_edited', oldValue: existing.comment, newValue: body.comment, metadata: { commentId } })
  return c.json({ comment: updated })
})

r.delete('/:id/comments/:commentId', requireAuth, async c => {
  const me = getUser(c)
  const ticketId = Number(c.req.param('id'))
  const commentId = Number(c.req.param('commentId'))
  if (Number.isNaN(ticketId) || Number.isNaN(commentId)) return c.json({ error: 'Invalid id' }, 400)

  const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
  if (!t) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const existing = await db.query.ticketComments.findFirst({
    where: and(eq(ticketComments.id, commentId), eq(ticketComments.ticketId, ticketId)) as any
  })
  if (!existing) return c.json({ error: 'Not found' }, 404)
  if (!canEditOrDeleteComment(me.role, existing.userId, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const res = await db.delete(ticketComments).where(eq(ticketComments.id, commentId)).returning({ id: ticketComments.id })
  if (!res.length) return c.json({ error: 'Not found' }, 404)
  await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticketId))
  await logTicketActivity(db, { ticketId, userId: me.id, action: 'comment_deleted', metadata: { commentId } })
  return c.json({ success: true })
})

export default r