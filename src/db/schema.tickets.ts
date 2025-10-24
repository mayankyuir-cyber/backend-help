// src/db/schema.tickets.ts
import {
  pgTable, serial, integer, text, timestamp, boolean, index, pgEnum,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
import { ticketPriorityEnum, ticketStatusEnum } from './schema.enums.js'

// Make sure this points to your Users table and that it's exported before this file.
import { users } from './schema.js'

// ─────────────────────────────────────────────────────────────────────────────
// SLA status enum (DB type: sla_status)
// ─────────────────────────────────────────────────────────────────────────────
export const slaStatusEnum = pgEnum('sla_status', [
  'on_time',
  'at_risk',
  'breached_response',
  'breached_resolution',
])

export const tickets = pgTable(
  'tickets',
  {
    id: serial('id').primaryKey(),

    // Multi-tenant (nullable for now)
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

    assignedToTeamId: integer('assigned_to_team_id'), // teams later
    categoryId: integer('category_id'),               // categories later

    // ── Lifecycle & SLA timestamps (plain timestamp to match existing DB) ──
    firstResponseAt: timestamp('first_response_at'),
    resolvedAt: timestamp('resolved_at'),
    closedAt: timestamp('closed_at'),

    // Due windows (no tz to avoid type drift)
    responseDueAt: timestamp('response_due_at'),
    resolutionDueAt: timestamp('resolution_due_at'),

    // When breaches actually happened
    slaResponseBreachedAt: timestamp('sla_response_breached_at'),
    slaResolutionBreachedAt: timestamp('sla_resolution_breached_at'),

    // Current SLA status (NOT NULL + default)
    slaStatus: slaStatusEnum('sla_status').notNull().default('on_time'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => ({
    byTenant: index('idx_tickets_tenant').on(t.tenantId),
    byStatus: index('idx_tickets_status').on(t.status),
    byAssigned: index('idx_tickets_assigned').on(t.assignedToId),
    byCreatedBy: index('idx_tickets_created_by').on(t.createdById),
    byCreatedAt: index('idx_tickets_created_at').on(t.createdAt),

    byStatusAssigned: index('idx_tickets_status_assigned').on(t.status, t.assignedToId),
    byTeamStatus: index('idx_tickets_team_status').on(t.assignedToTeamId, t.status),
    byCreatorCreatedAt: index('idx_tickets_creator_created_at').on(t.createdById, t.createdAt),

    // SLA dashboards / due queries
    byResponseDue: index('idx_tickets_response_due').on(t.responseDueAt),
    byResolutionDue: index('idx_tickets_resolution_due').on(t.resolutionDueAt),
    bySlaStatus: index('idx_tickets_sla_status').on(t.slaStatus),
  })
)

// ─────────────────────────────────────────────────────────────────────────────
// Comments
// ─────────────────────────────────────────────────────────────────────────────
export const ticketComments = pgTable(
  'ticket_comments',
  {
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

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => ({
    byTicket: index('idx_ticket_comments_ticket').on(t.ticketId),
    byTenant: index('idx_ticket_comments_tenant').on(t.tenantId),
    byTicketCreated: index('idx_ticket_comments_ticket_created').on(t.ticketId, t.createdAt),
  })
)

// ─────────────────────────────────────────────────────────────────────────────
// Activity
// ─────────────────────────────────────────────────────────────────────────────
export const ticketActivity = pgTable(
  'ticket_activity',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id'),

    ticketId: integer('ticket_id')
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),

    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'set null' }),

    action: text('action').notNull(), // created, updated, assigned, status_changed, ...
    oldValue: text('old_value'),
    newValue: text('new_value'),
    metadata: text('metadata'), // JSON string (optional)

    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => ({
    byTicket: index('idx_ticket_activity_ticket').on(t.ticketId),
    byTenant: index('idx_ticket_activity_tenant').on(t.tenantId),
    byTicketCreated: index('idx_ticket_activity_ticket_created').on(t.ticketId, t.createdAt),
  })
)

// ─────────────────────────────────────────────────────────────────────────────
// Relations (nice for db.query.* APIs & nested fetching)
// ─────────────────────────────────────────────────────────────────────────────
export const ticketsRelations = relations(tickets, ({ one, many }) => ({
  createdBy: one(users, {
    fields: [tickets.createdById],
    references: [users.id],
  }),
  assignedTo: one(users, {
    fields: [tickets.assignedToId],
    references: [users.id],
  }),
  comments: many(ticketComments),
  activity: many(ticketActivity),
}))

export const ticketCommentsRelations = relations(ticketComments, ({ one }) => ({
  ticket: one(tickets, {
    fields: [ticketComments.ticketId],
    references: [tickets.id],
  }),
  author: one(users, {
    fields: [ticketComments.userId],
    references: [users.id],
  }),
}))

export const ticketActivityRelations = relations(ticketActivity, ({ one }) => ({
  ticket: one(tickets, {
    fields: [ticketActivity.ticketId],
    references: [tickets.id],
  }),
  actor: one(users, {
    fields: [ticketActivity.userId],
    references: [users.id],
  }),
}))
