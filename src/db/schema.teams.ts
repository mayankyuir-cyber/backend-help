// backend/src/db/schema.teams.ts
import {
  pgTable,
  serial,
  integer,
  text,
  timestamp,
  boolean,
  pgEnum,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
import { users } from './schema.js'

// Enum for team member role
export const teamMemberRoleEnum = pgEnum('team_member_role', ['manager', 'member'])

/**
 * Teams
 * NOTE:
 * - tenantId is nullable for now (until Phase 67/68). Once Tenants core lands:
 *   - make this NOT NULL
 *   - add FK to tenants(id) with ON DELETE RESTRICT
 */
export const teams = pgTable(
  'teams',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id'), // TODO(Phase 67/68): NOT NULL + FK to tenants.id
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    email: text('email'),
    isActive: boolean('is_active').notNull().default(true),
    maxTicketCapacity: integer('max_ticket_capacity'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => ({
    byTenant: index('idx_teams_tenant').on(t.tenantId),
    byTenantActive: index('idx_teams_tenant_active').on(t.tenantId, t.isActive),
    bySlug: index('idx_teams_slug').on(t.slug),
    // Uniqueness per tenant: same slug cannot repeat within a tenant
    uTenantSlug: uniqueIndex('uq_teams_tenant_slug').on(t.tenantId, t.slug),
  }),
)


export const teamMembers = pgTable(
  'team_members',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: teamMemberRoleEnum('role').notNull().default('member'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => ({
    byTeam: index('idx_team_members_team').on(t.teamId),
    byUser: index('idx_team_members_user').on(t.userId),
    byTeamRole: index('idx_team_members_team_role').on(t.teamId, t.role),
    byTeamActive: index('idx_team_members_team_active').on(t.teamId, t.isActive),
    uTeamUser: uniqueIndex('uq_team_members_team_user').on(t.teamId, t.userId),
  }),
)


export const teamsRelations = relations(teams, ({ many }) => ({
  members: many(teamMembers),
}))

export const teamMembersRelations = relations(teamMembers, ({ one }) => ({
  team: one(teams, {
    fields: [teamMembers.teamId],
    references: [teams.id],
  }),
  user: one(users, {
    fields: [teamMembers.userId],
    references: [users.id],
  }),
}))

