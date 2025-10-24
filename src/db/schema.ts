import { pgTable, serial, integer, text, timestamp, boolean, pgEnum, index } from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'

export const roleEnum = pgEnum('user_role', ['admin', 'agent', 'user'])

export * from './schema.kb.js'
export * from './schema.tickets.js'
export * from './schema.ticketCategories.js'
export * from './schema.enums.js'
export * from './schema.teams.js'
export * from './schema.settings.js'
export * from './schema.admin_audit.js'
export * from './schema.kbFeedback.js'
export * from './schema.passwordReset.js'
export * from './schema.notificationPrefs.js'
export * from './schema.attachments.js'
export * from './schema.notifications.js'
export * from './schema.tickets.sla.js'
export * from './schema.ticketRatings.js'

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name'),
  isActive: boolean('is_active').notNull().default(true),

  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').notNull().default('user'),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
})

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
  // P2: fast revocation by user & cleanup by expiry
  byUser: index('sessions_user_idx').on(t.userId),
  byExpiry: index('sessions_expires_idx').on(t.expiresAt),
}))

// Placeholders for Better-Auth optional tables
export const accounts = pgTable('accounts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  providerAccountId: text('provider_account_id').notNull(),
})

export const verifications = pgTable('verifications', {
  id: serial('id').primaryKey(),
  identifier: text('identifier').notNull(),
  token: text('token').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})
