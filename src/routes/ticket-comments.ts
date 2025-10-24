import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, eq, inArray, isNull, asc } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '../db/index.js'
import { tickets, ticketComments } from '../db/schema.tickets.js'
import { users } from '../db/schema.js'

import { addCommentSchema } from '../validators/ticket.js'
import { requireAuth, getUser } from '../middleware/auth.js'
import {
  canCreateInternalNote,
  canEditOrDeleteComment,
  canViewTicket,
} from '../services/permissions.js'
import { logTicketActivity } from '../services/ticket-utils.js'

// notifications
import { notifyTicketComment } from '../services/notifications.js'

// attachments
import { attachments } from '../db/schema.attachments.js'
import { linkAttachmentsSchema } from '../validators/uploads.js'

const idParamSchema = z.object({ id: z.coerce.number().int().positive() })
const idCommentParamSchema = z.object({
  id: z.coerce.number().int().positive(),
  commentId: z.coerce.number().int().positive(),
})

// body schema: add comment + optional attachmentIds
const addCommentWithAttachmentsSchema = addCommentSchema.merge(linkAttachmentsSchema)

// Type for attachment data
type AttachmentData = {
  id: number
  fileName: string
  mimeType: string
  fileSize: number
  status: string
}

const r = new Hono()

/**
 * POST /:id/comments
 * Neon HTTP driver has no transactions.
 * We do sequential writes with best-effort compensation on failure.
 */
r.post(
  '/:id/comments',
  requireAuth,
  zValidator('param', idParamSchema),
  zValidator('json', addCommentWithAttachmentsSchema),
  async (c) => {
    const me = getUser(c)
    const { id: ticketId } = c.req.valid('param')
    const body = c.req.valid('json')
    const isInternal = body.isInternal ?? false
    const text = body.comment.trim()

    if (!text) return c.json({ error: 'Comment cannot be empty' }, 400)

    const t = await db.query.tickets.findFirst({
      where: eq(tickets.id, ticketId) as any,
    })
    if (!t) return c.json({ error: 'Not found' }, 404)
    if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)
    if (isInternal && !canCreateInternalNote(me.role)) return c.json({ error: 'Forbidden' }, 403)

    const now = new Date()
    let created: (typeof ticketComments.$inferSelect) | undefined = undefined
    let linkedIds: number[] = []

    try {
      // 1) Insert comment
      {
        const [row] = await db
          .insert(ticketComments)
          .values({
            tenantId: null,
            ticketId,
            userId: me.id,
            comment: text,
            isInternal,
          })
          .returning()
        
        if (!row) {
          throw new Error('Failed to create comment')
        }
        created = row
      }

      // 2) Link attachments (only caller-owned, complete, and unlinked)
      if (body.attachmentIds?.length) {
        const rows = await db
          .select()
          .from(attachments)
          .where(
            and(
              inArray(attachments.id, body.attachmentIds),
              eq(attachments.uploadedById, me.id),
              eq(attachments.status, 'complete'),
              isNull(attachments.relatedTo),
              isNull(attachments.relatedId),
            )
          )

        for (const a of rows) {
          await db
            .update(attachments)
            .set({ relatedTo: 'comment', relatedId: created.id })
            .where(eq(attachments.id, a.id))
          linkedIds.push(a.id)
        }
      }

      // 3) Stamp firstResponseAt (once) if agent/admin + bump updatedAt
      const isAgentOrAdmin = me.role === 'agent' || me.role === 'admin'
      const patch: Record<string, any> = { updatedAt: now }
      if (isAgentOrAdmin && !t.firstResponseAt) {
        patch.firstResponseAt = now
        if ((t as any).responseDueAt && now > new Date((t as any).responseDueAt)) {
          patch.slaResponseBreachedAt = now
        }
      }
      await db.update(tickets).set(patch).where(eq(tickets.id, ticketId))

      // 4) Activity (metadata includes attachments list)
      await logTicketActivity(db, {
        ticketId,
        userId: me.id,
        action: 'commented',
        metadata: { isInternal, attachmentIds: linkedIds },
      })
    } catch (err) {
      // Best-effort compensation: unlink any attachments we linked then delete comment
      try {
        if (linkedIds.length) {
          await db
            .update(attachments)
            .set({ relatedTo: null, relatedId: null })
            .where(inArray(attachments.id, linkedIds))
        }
      } catch {}

      try {
        if (created?.id) {
          await db.delete(ticketComments).where(eq(ticketComments.id, created.id))
        }
      } catch {}

      console.error('POST /:id/comments failed', err)
      return c.json({ error: 'Failed to add comment' }, 500)
    }

    // Build response payload (author + linked attachments)
    const [author] = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, created.userId))

    const linked = await db
      .select({
        id: attachments.id,
        fileName: attachments.fileName,
        mimeType: attachments.mimeType,
        fileSize: attachments.fileSize,
        status: attachments.status,
      })
      .from(attachments)
      .where(and(eq(attachments.relatedTo, 'comment'), eq(attachments.relatedId, created.id)))

    // Fire-and-forget notification
    ;(async () => {
      try {
        const snippet = text.slice(0, 240)
        await notifyTicketComment({
          ticketId,
          commentAuthorId: me.id,
          isInternal,
          snippet,
        })
      } catch (e) {
        console.error('notifyTicketComment failed', e)
      }
    })()

    return c.json(
      {
        comment: {
          ...created,
          user: author ?? null,
          attachments: linked.map((a) => ({
            id: a.id,
            fileName: a.fileName,
            mimeType: a.mimeType,
            fileSize: a.fileSize,
            status: a.status,
          })),
        },
      },
      201
    )
  }
)

/**
 * GET /:id/comments
 * - Users cannot see internal notes
 * - Joins author info
 * - Returns attachments per comment (batch)
 */
r.get('/:id/comments', requireAuth, zValidator('param', idParamSchema), async (c) => {
  const me = getUser(c)
  const { id: ticketId } = c.req.valid('param')

  const t = await db.query.tickets.findFirst({
    where: eq(tickets.id, ticketId) as any,
  })
  if (!t) return c.json({ error: 'Not found' }, 404)
  if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

  const hideInternal = me.role === 'user'

  const rows = await db
    .select({
      id: ticketComments.id,
      tenantId: ticketComments.tenantId,
      ticketId: ticketComments.ticketId,
      userId: ticketComments.userId,
      comment: ticketComments.comment,
      isInternal: ticketComments.isInternal,
      createdAt: ticketComments.createdAt,
      updatedAt: ticketComments.updatedAt,
      // joined user
      uId: users.id,
      uName: users.name,
      uEmail: users.email,
    })
    .from(ticketComments)
    .leftJoin(users, eq(users.id, ticketComments.userId))
    .where(
      hideInternal
        ? and(eq(ticketComments.ticketId, ticketId), eq(ticketComments.isInternal, false))
        : eq(ticketComments.ticketId, ticketId)
    )
    .orderBy(asc(ticketComments.createdAt))

  const comments = rows.map((r) => ({
    id: r.id,
    tenantId: r.tenantId,
    ticketId: r.ticketId,
    userId: r.userId,
    comment: r.comment,
    isInternal: r.isInternal,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    user: r.uId ? { id: r.uId, name: r.uName, email: r.uEmail } : null,
  }))

  // Batch-load attachments
  const ids = comments.map((cmt) => cmt.id)
  const attByComment = new Map<number, AttachmentData[]>()

  if (ids.length > 0) {
    const attRows = await db
      .select({
        id: attachments.id,
        relatedId: attachments.relatedId,
        fileName: attachments.fileName,
        mimeType: attachments.mimeType,
        fileSize: attachments.fileSize,
        status: attachments.status,
      })
      .from(attachments)
      .where(and(eq(attachments.relatedTo, 'comment'), inArray(attachments.relatedId, ids)))

    for (const a of attRows) {
      if (!a.relatedId) continue
      const arr = attByComment.get(a.relatedId) ?? []
      arr.push({
        id: a.id,
        fileName: a.fileName,
        mimeType: a.mimeType,
        fileSize: a.fileSize,
        status: a.status,
      })
      attByComment.set(a.relatedId, arr)
    }
  }

  const withAttachments = comments.map((cmt) => ({
    ...cmt,
    attachments: attByComment.get(cmt.id) ?? [],
  }))

  return c.json({ comments: withAttachments })
})

/**
 * PATCH /:id/comments/:commentId
 * - Only author or admin (per your canEditOrDeleteComment)
 * - Update text & bump ticket.updatedAt
 */
r.patch(
  '/:id/comments/:commentId',
  requireAuth,
  zValidator('param', idCommentParamSchema),
  zValidator('json', addCommentSchema.pick({ comment: true })),
  async (c) => {
    const me = getUser(c)
    const { id: ticketId, commentId } = c.req.valid('param')
    const { comment } = c.req.valid('json')
    const text = comment.trim()
    if (!text) return c.json({ error: 'Comment cannot be empty' }, 400)

    const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
    if (!t) return c.json({ error: 'Not found' }, 404)
    if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

    const existing = await db.query.ticketComments.findFirst({
      where: and(eq(ticketComments.id, commentId), eq(ticketComments.ticketId, ticketId)) as any,
    })
    if (!existing) return c.json({ error: 'Not found' }, 404)
    if (!canEditOrDeleteComment(me.role, existing.userId, me.id)) return c.json({ error: 'Forbidden' }, 403)

    const [updated] = await db
      .update(ticketComments)
      .set({ comment: text, updatedAt: new Date() })
      .where(eq(ticketComments.id, commentId))
      .returning()

    if (!updated) {
      return c.json({ error: 'Failed to update comment' }, 500)
    }

    await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticketId))

    await logTicketActivity(db, {
      ticketId,
      userId: me.id,
      action: 'comment_edited',
      oldValue: existing.comment,
      newValue: text,
      metadata: { commentId },
    })

    const [author] = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, updated.userId))

    const linked = await db
      .select({
        id: attachments.id,
        fileName: attachments.fileName,
        mimeType: attachments.mimeType,
        fileSize: attachments.fileSize,
        status: attachments.status,
      })
      .from(attachments)
      .where(and(eq(attachments.relatedTo, 'comment'), eq(attachments.relatedId, updated.id)))

    return c.json({
      comment: {
        ...updated,
        user: author ?? null,
        attachments: linked.map((a) => ({
          id: a.id,
          fileName: a.fileName,
          mimeType: a.mimeType,
          fileSize: a.fileSize,
          status: a.status,
        })),
      },
    })
  }
)

/**
 * DELETE /:id/comments/:commentId
 * - Unlink attachments first, then delete the comment
 * - Bump ticket.updatedAt and log activity
 * - No transactions: if delete fails after unlink, state is still consistent
 */
r.delete(
  '/:id/comments/:commentId',
  requireAuth,
  zValidator('param', idCommentParamSchema),
  async (c) => {
    const me = getUser(c)
    const { id: ticketId, commentId } = c.req.valid('param')

    const t = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) as any })
    if (!t) return c.json({ error: 'Not found' }, 404)
    if (!canViewTicket(me.role, t.createdById, me.id)) return c.json({ error: 'Forbidden' }, 403)

    const existing = await db.query.ticketComments.findFirst({
      where: and(eq(ticketComments.id, commentId), eq(ticketComments.ticketId, ticketId)) as any,
    })
    if (!existing) return c.json({ error: 'Not found' }, 404)
    if (!canEditOrDeleteComment(me.role, existing.userId, me.id)) return c.json({ error: 'Forbidden' }, 403)

    // 1) Unlink attachments (best effort)
    try {
      await db
        .update(attachments)
        .set({ relatedTo: null, relatedId: null })
        .where(and(eq(attachments.relatedTo, 'comment'), eq(attachments.relatedId, commentId)))
    } catch (e) {
      console.error('unlink attachments failed', e)
      // continue
    }

    // 2) Delete the comment
    const res = await db
      .delete(ticketComments)
      .where(eq(ticketComments.id, commentId))
      .returning({ id: ticketComments.id })

    if (!res.length) return c.json({ error: 'Not found' }, 404)

    // 3) Bump ticket + activity
    await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, ticketId))
    await logTicketActivity(db, {
      ticketId,
      userId: me.id,
      action: 'comment_deleted',
      metadata: { commentId },
    })

    return c.json({ success: true })
  }
)

export default r