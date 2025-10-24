import { pgTable, integer, text, timestamp, primaryKey } from 'drizzle-orm/pg-core'
import { users } from './schema.js' // adjust import if tickets live elsewhere
// If tickets are in schema.tickets.ts, ensure the import path is correct.
import { tickets} from './schema.tickets.js' // adjust import if tickets live elsewhere

export const ticketRatings = pgTable('ticket_ratings', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  ticketId: integer().references(() => tickets.id, { onDelete: 'cascade' }).notNull(),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  rating: integer().notNull(), // 1..5
  comment: text(),
  createdAt: timestamp().defaultNow().notNull(),
})
