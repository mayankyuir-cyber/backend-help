import { pgTable, serial, text, jsonb, integer, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core'
import { users } from './schema.js'

export const settings = pgTable(
  'settings',
  {
    id: serial('id').primaryKey(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    keyUq: uniqueIndex('settings_key_uq').on(t.key),
    keyIdx: index('settings_key_idx').on(t.key),
  }),
)

export const settingsAudit = pgTable(
  'settings_audit',
  {
    id: serial('id').primaryKey(),
    key: text('key').notNull(),
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value').notNull(),
    changedBy: integer('changed_by').references(() => users.id, { onDelete: 'set null' }),
    changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    auditKeyIdx: index('settings_audit_key_idx').on(t.key),
    auditChangedIdx: index('settings_audit_changed_at_idx').on(t.changedAt),
  }),
)
