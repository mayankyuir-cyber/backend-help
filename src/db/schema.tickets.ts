// src/db/schema.tickets.ts
import {
  pgTable, serial, integer, text, timestamp, boolean, index,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
import { ticketPriorityEnum, ticketStatusEnum } from './schema.enums.js'

// ⚠️ Make sure this import points to the file that defines your Users table,
// and ensure that file is exported BEFORE this one in schema.index.ts.
import { users } from './schema.js' // ← adjust to your actual users schema path

export const tickets = pgTable('tickets', {
  id: serial('id').primaryKey(),

  // multi-tenancy ready (nullable for now)
  tenantId: integer('tenant_id'),

  ticketNumber: text('ticket_number').notNull().unique(), // e.g., TKT-000001
  title: text('title').notNull(),
  description: text('description').notNull(),

  status: ticketStatusEnum('status').notNull().default('open'),
  priority: ticketPriorityEnum('priority').notNull().default('medium'),

  createdById: integer('created_by_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),

  assignedToId: integer('assigned_to_id')
    .references(() => users.id),

  assignedToTeamId: integer('assigned_to_team_id'), // teams come later

  categoryId: integer('category_id'), // links to ticket categories (Phase 32)

  firstResponseAt: timestamp('first_response_at'),
  resolvedAt: timestamp('resolved_at'),
  closedAt: timestamp('closed_at'),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
  byTenant: index('idx_tickets_tenant').on(t.tenantId),
  byStatus: index('idx_tickets_status').on(t.status),
  byAssigned: index('idx_tickets_assigned').on(t.assignedToId),
  byCreatedBy: index('idx_tickets_created_by').on(t.createdById),
  byCreatedAt: index('idx_tickets_created_at').on(t.createdAt),

  byStatusAssigned: index('idx_tickets_status_assigned').on(t.status, t.assignedToId),
  byTeamStatus: index('idx_tickets_team_status').on(t.assignedToTeamId, t.status),
  byCreatorCreatedAt: index('idx_tickets_creator_created_at').on(t.createdById, t.createdAt),
}))

export const ticketComments = pgTable('ticket_comments', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id'),

  ticketId: integer('ticket_id')
    .notNull()
    .references(() => tickets.id, { onDelete: 'cascade' }),

  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),

  comment: text('comment').notNull(),
  isInternal: boolean('is_internal').notNull().default(false),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (t) => ({
  byTicket: index('idx_ticket_comments_ticket').on(t.ticketId),
  byTenant: index('idx_ticket_comments_tenant').on(t.tenantId),
}))

export const ticketActivity = pgTable('ticket_activity', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id'),

  ticketId: integer('ticket_id')
    .notNull()
    .references(() => tickets.id, { onDelete: 'cascade' }),

  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'set null' }),

  action: text('action').notNull(), // created, updated, assigned, status_changed, priority_changed, commented, comment_edited, comment_deleted, deleted
  oldValue: text('old_value'),
  newValue: text('new_value'),
  metadata: text('metadata'), // JSON string (optional)

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
  byTicket: index('idx_ticket_activity_ticket').on(t.ticketId),
  byTenant: index('idx_ticket_activity_tenant').on(t.tenantId),
}))
