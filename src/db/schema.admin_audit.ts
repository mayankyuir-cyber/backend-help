import { pgTable, serial, integer, text, jsonb, timestamp, index } from 'drizzle-orm/pg-core'
import { users } from './schema.js' // import from where 'users' is actually defined

export const userAdminAudit = pgTable(
  'user_admin_audit',
  {
    id: serial('id').primaryKey(),
    targetUserId: integer('target_user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
    action: text('action').notNull(), // 'role_changed' | 'status_changed' | 'updated'
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value'),
    changedBy: integer('changed_by').references(() => users.id, { onDelete: 'set null' }),
    changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    idxTarget: index('uaa_target_idx').on(t.targetUserId),
    idxChanged: index('uaa_changed_idx').on(t.changedAt),
  })
)
