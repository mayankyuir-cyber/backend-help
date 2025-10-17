// src/db/schema.ticketCategories.ts
import { pgTable, serial, text, integer } from 'drizzle-orm/pg-core'
import { ticketPriorityEnum } from './schema.enums.js'

export const ticketCategories = pgTable('ticket_categories', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  // default priority uses the shared enum
  defaultPriority: ticketPriorityEnum('default_priority').default('medium'),
  // SLAs in minutes (optional)
  slaResponseTime: integer('sla_response_time'),
  slaResolutionTime: integer('sla_resolution_time'),
})
