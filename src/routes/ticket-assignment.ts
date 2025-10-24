import { Hono } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import { tickets } from '../db/schema.tickets.js'
import { teams, teamMembers } from '../db/schema.teams.js'
import { users } from '../db/schema.js'
import {
  autoAssignSchema,
  assignToTeamSchema, // kept for external references (unused below)
  bulkAssignSchema,
} from '../validators/ticketAssignment.js'

// ✅ notifications + activity log (F2-ready)
import { notifyTicketAssigned } from '../services/notifications.js'
import { logTicketActivity } from '../services/ticket-utils.js'

const r = new Hono()

/* ----------------------------- helpers ----------------------------- */

async function getTicket(id: number) {
  const t = await db.select().from(tickets).where(eq(tickets.id, id)).limit(1)
  return t[0]
}

async function getTeam(id: number) {
  const t = await db.select().from(teams).where(eq(teams.id, id)).limit(1)
  return t[0]
}

async function getAgentOrAdmin(id: number) {
  const u = await db
    .select({ id: users.id, role: users.role, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, id))
    .limit(1)
  return u[0] ?? null
}

async function memberAgentsForTeam(teamId: number) {
  const ms = await db
    .select({
      userId: teamMembers.userId,
      isActive: teamMembers.isActive,
      role: teamMembers.role,
    })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, teamId))

  if (!ms.length) return []
  const ids = ms.filter((m) => m.isActive).map((m) => m.userId)
  if (!ids.length) return []

  const us = await db
    .select({
      id: users.id,
      role: users.role,
      name: users.name,
      email: users.email,
    })
    .from(users)
    .where(inArray(users.id, ids))

  // Only agents are eligible for auto-assign
  return us.filter((u) => u.role === 'agent')
}

async function currentWorkloadForAgents(agentIds: number[], teamId?: number) {
  if (!agentIds.length) return new Map<number, number>()

  const activeStatuses = ['open', 'in_progress', 'waiting_response'] as const
  const rows = await db
    .select({
      assignedToId: tickets.assignedToId,
      n: count(),
    })
    .from(tickets)
    .where(
      and(
        inArray(tickets.status, activeStatuses),
        inArray(tickets.assignedToId, agentIds),
        teamId ? eq(tickets.assignedToTeamId, teamId) : sql`true`
      )
    )
    .groupBy(tickets.assignedToId)

  const m = new Map<number, number>()
  for (const id of agentIds) m.set(id, 0)
  for (const r of rows) m.set(Number(r.assignedToId), Number(r.n))
  return m
}

/** Pick least-loaded eligible agent in a team */
async function pickAgentLeastLoaded(teamId: number, respectCapacity: boolean) {
  const teamRow = await getTeam(teamId)
  if (!teamRow) return { agentId: null as number | null, reason: 'TEAM_NOT_FOUND' as const }

  const agents = await memberAgentsForTeam(teamId)
  if (!agents.length) return { agentId: null, reason: 'NO_ELIGIBLE_AGENT' as const }

  // Optional: team capacity (total active tickets for the team)
  if (respectCapacity && teamRow.maxTicketCapacity != null) {
    const [{ c }] = (await db.execute<any>(sql/*sql*/`
      SELECT COUNT(*)::int AS c
      FROM tickets
      WHERE assigned_to_team_id = ${teamId}
        AND status IN ('open','in_progress','waiting_response')
    `)).rows ?? [{ c: 0 }]
    if (Number(c) >= Number(teamRow.maxTicketCapacity)) {
      return { agentId: null, reason: 'TEAM_AT_CAPACITY' as const }
    }
  }

  const agentIds = agents.map((a) => a.id as number)
  const workloads = await currentWorkloadForAgents(agentIds, teamId)

  // Choose min workload; tie-break by smallest user id for determinism
  let best: { id: number; load: number } | null = null
  for (const id of agentIds) {
    const load = workloads.get(id) ?? 0
    if (!best || load < best.load || (load === best.load && id < best.id)) {
      best = { id, load }
    }
  }
  if (!best) return { agentId: null, reason: 'NO_ELIGIBLE_AGENT' as const }
  return { agentId: best.id, reason: null as null }
}

function isAssignableStatus(status: string) {
  return !['resolved', 'closed'].includes(status)
}

/* ----------------------------- endpoints ----------------------------- */

/**
 * POST /api/tickets/:id/auto-assign
 * Body: { teamId?, strategy='least_loaded', respectCapacity=true }
 * Role: agent or admin
 */
r.post(
  '/api/tickets/:id/auto-assign',
  requireAuth,
  requireRole(['agent', 'admin'] as any),
  zValidator('json', autoAssignSchema),
  async (c) => {
    const me = getUser(c)
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) return c.json({ errorCode: 'BAD_ID', message: 'Invalid id' }, 400)

    const body = c.req.valid('json')
    const t = await getTicket(id)
    if (!t) return c.json({ errorCode: 'NOT_FOUND', message: 'Ticket not found' }, 404)

    if (!isAssignableStatus(String((t as any).status))) {
      return c.json({ errorCode: 'TICKET_NOT_ASSIGNABLE', message: 'Ticket is resolved/closed' }, 409)
    }

    const targetTeamId =
      body.teamId ?? (t as any).assignedToTeamId ?? (t as any).assigned_to_team_id
    if (!targetTeamId) {
      return c.json({ errorCode: 'NO_TEAM', message: 'No team provided and ticket has no team assigned' }, 400)
    }

    const teamRow = await getTeam(Number(targetTeamId))
    if (!teamRow) return c.json({ errorCode: 'TEAM_NOT_FOUND', message: `Team id ${targetTeamId} not found` }, 400)
    if (teamRow.isActive === false) return c.json({ errorCode: 'TEAM_INACTIVE', message: 'Team is inactive' }, 422)

    // choose agent
    const { agentId, reason } = await pickAgentLeastLoaded(Number(targetTeamId), body.respectCapacity)
    if (!agentId) {
      const map: Record<string, string> = {
        NO_ELIGIBLE_AGENT: 'No eligible agent available',
        TEAM_AT_CAPACITY: 'Team is at capacity',
        TEAM_NOT_FOUND: 'Team not found',
      }
      return c.json({ errorCode: reason ?? 'NO_ELIGIBLE_AGENT', message: map[reason ?? 'NO_ELIGIBLE_AGENT'] }, 409)
    }

    // race-safe: only assign if currently unassigned
    const [updated] = await db
      .update(tickets)
      .set({
        assignedToTeamId: Number(targetTeamId) as any,
        assignedToId: agentId as any,
        updatedAt: sql`now()`,
      })
      .where(and(eq(tickets.id, id), isNull(tickets.assignedToId)))
      .returning()

    if (!updated) {
      return c.json({ errorCode: 'ALREADY_ASSIGNED', message: 'Ticket already assigned' }, 409)
    }

    // activity log
    await logTicketActivity(db, {
      ticketId: id,
      userId: me.id,
      action: 'assigned',
      oldValue: JSON.stringify({
        assignedToId: (t as any).assignedToId ?? (t as any).assigned_to_id ?? null,
        assignedToTeamId: (t as any).assignedToTeamId ?? (t as any).assigned_to_team_id ?? null,
      }),
      newValue: JSON.stringify({
        assignedToId: updated.assignedToId,
        assignedToTeamId: updated.assignedToTeamId,
      }),
      metadata: { strategy: body.strategy ?? 'least_loaded', auto: true },
    })

    // notify chosen agent
    try {
      await notifyTicketAssigned(id, agentId)
    } catch (e) {
      console.error('notifyTicketAssigned (auto-assign) failed', e)
    }

    return c.json({ assignedToTeamId: Number(targetTeamId), assignedToId: agentId, ticket: updated })
  }
)

/**
 * POST /api/teams/:teamId/assign-ticket
 * Body: { ticketId: number }
 * Assign ticket to team (no agent). Role: agent or admin
 */
r.post(
  '/api/teams/:teamId/assign-ticket',
  requireAuth,
  requireRole(['agent', 'admin'] as any),
  zValidator('json', z.object({ ticketId: z.number() })),
  async (c) => {
    const me = getUser(c)
    const teamId = Number(c.req.param('teamId'))
    const { ticketId } = c.req.valid('json')
    if (!Number.isFinite(teamId) || !Number.isFinite(ticketId)) {
      return c.json({ errorCode: 'BAD_ID', message: 'Invalid ids' }, 400)
    }

    const teamRow = await getTeam(teamId)
    if (!teamRow) return c.json({ errorCode: 'TEAM_NOT_FOUND', message: `Team id ${teamId} not found` }, 400)
    if (teamRow.isActive === false) return c.json({ errorCode: 'TEAM_INACTIVE', message: 'Team is inactive' }, 422)

    const tkt = await getTicket(ticketId)
    if (!tkt) return c.json({ errorCode: 'NOT_FOUND', message: 'Ticket not found' }, 404)
    if (!isAssignableStatus(String((tkt as any).status))) {
      return c.json({ errorCode: 'TICKET_NOT_ASSIGNABLE', message: 'Ticket is resolved/closed' }, 409)
    }

    const [updated] = await db
      .update(tickets)
      .set({
        assignedToTeamId: teamId as any,
        assignedToId: null as any,
        updatedAt: sql`now()`,
      })
      .where(eq(tickets.id, ticketId))
      .returning()

    if (!updated) {
      return c.json({ error: 'Failed to update ticket' }, 500)
    }

    await logTicketActivity(db, {
      ticketId,
      userId: me.id,
      action: 'assigned',
      oldValue: JSON.stringify({
        assignedToId: (tkt as any).assignedToId ?? (tkt as any).assigned_to_id ?? null,
        assignedToTeamId: (tkt as any).assignedToTeamId ?? (tkt as any).assigned_to_team_id ?? null,
      }),
      newValue: JSON.stringify({
        assignedToId: null,
        assignedToTeamId: teamId,
      }),
      metadata: { teamQueue: true },
    })

    // no email here (no specific agent)
    return c.json({ assignedToTeamId: teamId, assignedToId: null, ticket: updated })
  }
)

/**
 * POST /api/tickets/:id/reassign
 * Accepts:
 *   { assigneeUserId?: number | null, teamId?: number | null, reason?: string }
 *   Aliases: agentId, assignedToId, newAssigneeId, assignedToTeamId, newTeamId
 * Role: agent or admin
 */
const reassignInput = z
  .object({
    assigneeUserId: z.coerce.number().int().positive().optional(),
    teamId: z.coerce.number().int().positive().optional(),
    reason: z.string().max(500).optional(),
  })
  .refine((v) => v.assigneeUserId != null || v.teamId != null, {
    message: 'Provide either assigneeUserId or teamId',
  })

function normalizeReassign(raw: any) {
  const first = (...vals: any[]) => vals.find((v) => v !== undefined && v !== null && v !== '')
  const assigneeUserId = first(raw?.assigneeUserId, raw?.agentId, raw?.assignedToId, raw?.newAssigneeId)
  const teamId = first(raw?.teamId, raw?.assignedToTeamId, raw?.newTeamId)
  const reason = raw?.reason
  return { assigneeUserId, teamId, reason }
}

r.post(
  '/api/tickets/:id/reassign',
  requireAuth,
  requireRole(['agent', 'admin'] as any),
  async (c) => {
    const me = getUser(c)
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) return c.json({ errorCode: 'BAD_ID', message: 'Invalid id' }, 400)

    let raw: any
    try {
      raw = await c.req.json()
    } catch {
      return c.json({ errorCode: 'INVALID_JSON', message: 'Invalid JSON body' }, 400)
    }

    const normalized = normalizeReassign(raw)
    const parsed = reassignInput.safeParse(normalized)
    if (!parsed.success) {
      return c.json({ errorCode: 'VALIDATION_FAILED', message: parsed.error.flatten() }, 422)
    }
    const { assigneeUserId, teamId, reason } = parsed.data

    const t = await getTicket(id)
    if (!t) return c.json({ errorCode: 'NOT_FOUND', message: 'Ticket not found' }, 404)
    if (!isAssignableStatus(String((t as any).status))) {
      return c.json({ errorCode: 'TICKET_NOT_ASSIGNABLE', message: 'Ticket is resolved/closed' }, 409)
    }

    const prevAssignedToId = (t as any).assignedToId ?? (t as any).assigned_to_id ?? null
    const prevAssignedToTeamId = (t as any).assignedToTeamId ?? (t as any).assigned_to_team_id ?? null

    // Validate targets
    let assigneeRow: Awaited<ReturnType<typeof getAgentOrAdmin>> | null = null
    let teamRow: Awaited<ReturnType<typeof getTeam>> | null = null

    if (assigneeUserId != null) {
      assigneeRow = await getAgentOrAdmin(Number(assigneeUserId))
      if (!assigneeRow) return c.json({ errorCode: 'ASSIGNEE_NOT_FOUND', message: `Assignee user ${assigneeUserId} not found` }, 404)
      if (assigneeRow.role !== 'agent' && assigneeRow.role !== 'admin') {
        return c.json({ errorCode: 'ASSIGNEE_NOT_ELIGIBLE', message: `User ${assigneeUserId} must be agent or admin` }, 422)
      }
    }
    if (teamId != null) {
      teamRow = await getTeam(Number(teamId))
      if (!teamRow) return c.json({ errorCode: 'TEAM_NOT_FOUND', message: `Team id ${teamId} not found` }, 404)
      if (teamRow.isActive === false) return c.json({ errorCode: 'TEAM_INACTIVE', message: 'Team is inactive' }, 422)
    }

    // Optional: if both teamId and assigneeUserId are provided, ensure the assignee is a member of that team
    if (teamId != null && assigneeUserId != null) {
      const m = await db
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(and(eq(teamMembers.teamId, Number(teamId)), eq(teamMembers.userId, Number(assigneeUserId))))
        .limit(1)
      if (!m.length) {
        return c.json({ errorCode: 'ASSIGNEE_NOT_IN_TEAM', message: 'Assignee is not a member of the team' }, 422)
      }
    }

    // Build update
    const update: any = { updatedAt: sql`now()` }
    if (teamId != null) {
      update.assignedToTeamId = Number(teamId) as any
      if (assigneeUserId == null) {
        // team queue: clear agent if not provided
        update.assignedToId = null as any
      }
    }
    if (assigneeUserId != null) {
      update.assignedToId = Number(assigneeUserId) as any
    }

    // Prevent no-op
    if (
      (update.assignedToId ?? prevAssignedToId) === prevAssignedToId &&
      (update.assignedToTeamId ?? prevAssignedToTeamId) === prevAssignedToTeamId
    ) {
      return c.json({ errorCode: 'ASSIGNMENT_UNCHANGED', message: 'Assignment unchanged' }, 409)
    }

    const [updated] = await db.update(tickets).set(update).where(eq(tickets.id, id)).returning()

    if (!updated) {
      return c.json({ error: 'Failed to update ticket' }, 500)
    }

    await logTicketActivity(db, {
      ticketId: id,
      userId: me.id,
      action: 'assigned',
      oldValue: JSON.stringify({
        assignedToId: prevAssignedToId,
        assignedToTeamId: prevAssignedToTeamId,
      }),
      newValue: JSON.stringify({
        assignedToId: updated.assignedToId ?? null,
        assignedToTeamId: updated.assignedToTeamId ?? null,
      }),
      metadata: reason ? { reason } : undefined,
    })

    // Notify only when a new individual agent is set and actually changed
    if (update.assignedToId != null && Number(update.assignedToId) !== Number(prevAssignedToId)) {
      try {
        await notifyTicketAssigned(id, Number(update.assignedToId))
      } catch (e) {
        console.error('notifyTicketAssigned (reassign) failed', e)
      }
    }

    return c.json({ success: true, ticket: updated })
  }
)

/**
 * POST /api/tickets/bulk-assign
 * Body: { ticketIds: number[], agentId?: number, teamId?: number }
 * Role: admin
 */
r.post(
  '/api/tickets/bulk-assign',
  requireAuth,
  requireRole('admin'),
  zValidator('json', bulkAssignSchema),
  async (c) => {
    const me = getUser(c)
    const { ticketIds, agentId, teamId } = c.req.valid('json')

    // upfront validations
    if (agentId != null) {
      const ag = await getAgentOrAdmin(Number(agentId))
      if (!ag) return c.json({ errorCode: 'ASSIGNEE_NOT_FOUND', message: `Assignee user ${agentId} not found` }, 404)
      if (ag.role !== 'agent' && ag.role !== 'admin') {
        return c.json({ errorCode: 'ASSIGNEE_NOT_ELIGIBLE', message: `User ${agentId} must be agent or admin` }, 422)
      }
    }
    if (teamId != null) {
      const tm = await getTeam(Number(teamId))
      if (!tm) return c.json({ errorCode: 'TEAM_NOT_FOUND', message: `Team id ${teamId} not found` }, 404)
      if (tm.isActive === false) return c.json({ errorCode: 'TEAM_INACTIVE', message: 'Team is inactive' }, 422)
    }

    // Before state for logs + notifications
    const before = await db
      .select({ id: tickets.id, assignedToId: tickets.assignedToId, assignedToTeamId: tickets.assignedToTeamId })
      .from(tickets)
      .where(inArray(tickets.id, ticketIds))

    const result = await db.transaction(async (tx) => {
      let updated = 0
      if (agentId != null) {
        const res = await tx
          .update(tickets)
          .set({ assignedToId: Number(agentId) as any, updatedAt: sql`now()` })
          .where(inArray(tickets.id, ticketIds))
          .returning({ id: tickets.id })
        updated = res.length
      } else if (teamId != null) {
        const res = await tx
          .update(tickets)
          .set({
            assignedToTeamId: Number(teamId) as any,
            assignedToId: null as any,
            updatedAt: sql`now()`,
          })
          .where(inArray(tickets.id, ticketIds))
          .returning({ id: tickets.id })
        updated = res.length
      }
      return { updated }
    })

    const after = await db
      .select({ id: tickets.id, assignedToId: tickets.assignedToId, assignedToTeamId: tickets.assignedToTeamId })
      .from(tickets)
      .where(inArray(tickets.id, ticketIds))

    const afterMap = new Map(after.map((r) => [r.id, r]))
    const notifyTasks: Promise<unknown>[] = []

    for (const prev of before) {
      const cur = afterMap.get(prev.id)
      if (!cur) continue

      await logTicketActivity(db, {
        ticketId: prev.id,
        userId: me.id,
        action: 'assigned',
        oldValue: JSON.stringify({
          assignedToId: prev.assignedToId ?? null,
          assignedToTeamId: prev.assignedToTeamId ?? null,
        }),
        newValue: JSON.stringify({
          assignedToId: cur.assignedToId ?? null,
          assignedToTeamId: cur.assignedToTeamId ?? null,
        }),
        metadata: { bulk: true },
      })

      if (agentId != null && cur.assignedToId != null && cur.assignedToId !== prev.assignedToId) {
        notifyTasks.push(notifyTicketAssigned(prev.id, Number(cur.assignedToId)))
      }
    }

    if (notifyTasks.length) {
      try {
        await Promise.allSettled(notifyTasks)
      } catch (e) {
        console.error('bulk notifyTicketAssigned failed', e)
      }
    }

    return c.json({ success: true, ...result })
  }
)

export default r