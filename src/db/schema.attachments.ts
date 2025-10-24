import { pgTable, serial, text, integer, timestamp, index, pgEnum } from 'drizzle-orm/pg-core'
import { users } from './schema.js'

export const attachmentRelatedEnum = pgEnum('attachment_related', ['ticket', 'comment', 'kb_article'])

export const attachments = pgTable('attachments', {
  id: serial('id').primaryKey(),

  // Cloudinary identifiers
  storageKey: text('storage_key').notNull(),  // Cloudinary public_id
  resourceType: text('resource_type').notNull().default('auto'), // image|video|raw|auto
  deliveryType: text('delivery_type').notNull().default('authenticated'), // authenticated|upload|private
  version: text('version'), // optional Cloudinary version

  // File props
  fileName: text('file_name').notNull(),
  fileSize: integer('file_size').notNull(), // bytes
  mimeType: text('mime_type').notNull(),
  checksum: text('checksum'),

  // Ownership & linking
  uploadedById: integer('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
  relatedTo: attachmentRelatedEnum('related_to'),
  relatedId: integer('related_id'),

  // Lifecycle
  status: text('status').notNull().default('pending'), // pending|complete|revoked
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => ({
  byKey: index('attachments_key_idx').on(t.storageKey),
  byRelated: index('attachments_related_idx').on(t.relatedTo, t.relatedId),
  byUploader: index('attachments_uploader_idx').on(t.uploadedById),
}))
