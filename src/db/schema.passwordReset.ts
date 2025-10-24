import { pgTable, serial, integer, text, timestamp, index } from 'drizzle-orm/pg-core'
import { users } from './schema.js' // your existing users table

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  tokenHash: text('token_hash').notNull(), // sha256(token)
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  requestedIp: text('requested_ip'),
  requestedUserAgent: text('requested_user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  userIdx: index('prt_user_idx').on(t.userId),
  expiresIdx: index('prt_expires_idx').on(t.expiresAt),
}))

// Optional helper to set standard TTL (e.g., 30 minutes)
export const PASSWORD_RESET_TTL_MINUTES = 30
