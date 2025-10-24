import { pgTable, serial, integer, text, timestamp, jsonb, index } from 'drizzle-orm/pg-core'
import { users } from './schema.js'

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),

  // display fields
  type: text('type').notNull(),                     // e.g., 'ticket.created', 'ticket.assigned', 'ticket.comment', 'ticket.status'
  title: text('title').notNull(),
  body: text('body'),
  data: jsonb('data'),                              // { ticketId, ticketNumber, commentId, oldStatus, newStatus, ... }

  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  byUser: index('notifications_user_idx').on(t.userId),
  byUserCreated: index('notifications_user_created_idx').on(t.userId, t.createdAt),

  byUserRead: index('notifications_user_read_idx').on(t.userId, t.readAt),

}))
