import { pgTable, integer, boolean, timestamp, primaryKey } from 'drizzle-orm/pg-core'
import { users } from './schema.js'

/**
 * Per-user notification preferences.
 * Defaults are "true" for essentials; user can opt-out.
 */
export const userNotificationPrefs = pgTable(
  'user_notification_prefs',
  {
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    // Ticket lifecycle
    onTicketCreated: boolean('on_ticket_created').notNull().default(true),
    onTicketAssigned: boolean('on_ticket_assigned').notNull().default(true),
    onTicketComment: boolean('on_ticket_comment').notNull().default(true),
    onTicketStatusChanged: boolean('on_ticket_status_changed').notNull().default(true),

    // Future: digest settings, channels
    // digestDaily: boolean('digest_daily').notNull().default(false),

    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId] }),
  }),
)
