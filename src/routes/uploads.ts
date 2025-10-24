import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { requireAuth, getUser } from '../middleware/auth.js'
import { presignUploadSchema, completeUploadSchema } from '../validators/uploads.js'
import { db } from '../db/index.js'
import { attachments } from '../db/schema.attachments.js'
import { eq, and, isNull } from 'drizzle-orm'
import { signUpload, signedDeliveryUrl } from '../services/storage/cloudinary.js'
import mime from 'mime'
import { tickets, ticketComments } from '../db/schema.tickets.js'
import type { AppBindings } from '../types/hono.js'

const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
])
const MAX_SIZE = Number(process.env.MAX_UPLOAD_SIZE_BYTES || 10 * 1024 * 1024)

const r = new Hono<AppBindings>()

r.use('*', requireAuth)

/**
 * POST /api/uploads/presign
 * Body: { fileName, mimeType, fileSize, checksum? }
 * Returns Cloudinary signature payload + creates a pending attachment row.
 */
r.post('/presign', zValidator('json', presignUploadSchema), async (c) => {
  const me = getUser(c)
  const { fileName, mimeType, fileSize, checksum } = c.req.valid('json')

  if (fileSize > MAX_SIZE) return c.json({ error: 'File too large' }, 400)
  const extType = mime.getType(fileName) || mimeType
  if (!ALLOWED_MIME.has(extType)) return c.json({ error: 'File type not allowed' }, 400)

  // Decide Cloudinary resource type
  const resourceType: 'image'|'video'|'raw'|'auto' =
    extType.startsWith('image/') ? 'image'
    : extType.startsWith('video/') ? 'video'
    : 'raw'

  // Create pending DB row
  const [row] = await db.insert(attachments).values({
    storageKey: 'pending', // will be set at completion
    resourceType,
    fileName,
    fileSize,
    mimeType: extType,
    checksum,
    uploadedById: me.id,
    status: 'pending',
  }).returning()

  if (!row) {
    return c.json({ error: 'Failed to create attachment' }, 500)
  }

  // Generate signed upload payload
  const signed = signUpload({
    resourceType,
    type: 'authenticated', // private delivery
    extra: {
      // You can set eager transforms etc. here if needed
      // public_id optional: let Cloudinary generate from filename
      folder: process.env.CLOUDINARY_UPLOAD_FOLDER || 'helpdesk/uploads',
    },
  })

  return c.json({
    attachmentId: row.id,
    upload: {
      ...signed, // { cloudName, apiKey, timestamp, signature, folder, type, resourceType, uploadUrl, params }
    },
  })
})

/**
 * POST /api/uploads/complete
 * Body: { attachmentId, publicId, resourceType, version, secureUrl, bytes, format, originalFilename }
 * Marks attachment as complete and stores Cloudinary identifiers.
 */
r.post('/complete', zValidator('json', completeUploadSchema), async (c) => {
  const me = getUser(c)
  const body = c.req.valid('json')

  const [row] = await db.select().from(attachments).where(eq(attachments.id, body.attachmentId))
  if (!row) return c.json({ error: 'Attachment not found' }, 404)
  if (row.uploadedById !== me.id && me.role !== 'admin' && me.role !== 'agent') {
    return c.json({ error: 'Forbidden' }, 403)
  }
  if (row.status !== 'pending') return c.json({ error: 'Invalid state' }, 400)

  const [updated] = await db.update(attachments).set({
    storageKey: body.publicId,
    resourceType: body.resourceType ?? row.resourceType,
    version: body.version,
    // prefer bytes/mime from Cloudinary if provided
    fileSize: body.bytes ?? row.fileSize,
    mimeType: row.mimeType,
    fileName: body.originalFilename ?? row.fileName,
    status: 'complete',
    completedAt: new Date(),
    deliveryType: 'authenticated',
  }).where(eq(attachments.id, row.id)).returning()

  if (!updated) {
    return c.json({ error: 'Failed to update attachment' }, 500)
  }

  return c.json({ attachment: updated })
})

/**
 * GET /api/uploads/:id/url
 * Returns a short-lived signed delivery URL after permission checks.
 */
r.get('/:id/url', async (c) => {
  const me = getUser(c)
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return c.json({ error: 'Bad id' }, 400)

  const [att] = await db.select().from(attachments).where(eq(attachments.id, id))
  if (!att) return c.json({ error: 'Not found' }, 404)
  if (att.status !== 'complete') return c.json({ error: 'Not available' }, 400)

  // If unattached, only uploader or privileged roles can fetch
  if (!att.relatedTo || !att.relatedId) {
    const allowed = att.uploadedById === me.id || me.role === 'admin' || me.role === 'agent'
    if (!allowed) return c.json({ error: 'Forbidden' }, 403)
  }

  // Check related entity permissions
  if (att.relatedTo === 'ticket') {
    const [t] = await db.select().from(tickets).where(eq(tickets.id, att.relatedId!))
    if (!t) return c.json({ error: 'Ticket not found' }, 404)
    const can = me.role === 'admin' || me.role === 'agent' || t.createdById === me.id || t.assignedToId === me.id
    if (!can) return c.json({ error: 'Forbidden' }, 403)
  } else if (att.relatedTo === 'comment') {
    const [cm] = await db.select().from(ticketComments).where(eq(ticketComments.id, att.relatedId!))
    if (!cm) return c.json({ error: 'Comment not found' }, 404)
    const [t] = await db.select().from(tickets).where(eq(tickets.id, cm.ticketId!))
    if (!t) return c.json({ error: 'Ticket not found' }, 404)
    const can = me.role === 'admin' || me.role === 'agent' || t.createdById === me.id || t.assignedToId === me.id
    if (!can) return c.json({ error: 'Forbidden' }, 403)
    if (cm.isInternal && me.role === 'user') return c.json({ error: 'Forbidden' }, 403)
  } else if (att.relatedTo === 'kb_article') {
    if (me.role !== 'admin' && me.role !== 'agent') return c.json({ error: 'Forbidden' }, 403)
  }

  const { url } = signedDeliveryUrl({
    publicId: att.storageKey,
    resourceType: (att.resourceType as any) || 'image',
    type: (att.deliveryType as any) || 'authenticated',
    expiresInSec: 300,
    transform: 'f_auto,q_auto', // auto-format/quality for images
  })
  return c.json({ url })
})

export default r