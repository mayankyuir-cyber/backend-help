// backend/src/routes/ticket-assignment.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import { eq, and, inArray, sql, desc } from 'drizzle-orm'

import { tickets } from '../db/schema.tickets.js' // adjust path if different in your repo
import { teams, teamMembers } from '../db/schema.teams.js'
import { users } from '../db/schema.js'
import {
  autoAssignSchema,
  assignToTeamSchema,
  reassignSchema,
  bulkAssignSchema,
} from '../validators/ticketAssignment.js'
import z from 'zod'

// OPTIONAL: if you have a ticketActivity table exported, uncomment the next line and use logActivity()
// import { ticketActivity } from '../db/schema.tickets'

const r = new Hono()

/** ---------- Helpers ---------- */

// Temporary: resolve tenant from header until you add proper tenant middleware
function resolveTenantId(c: any): number | undefined {
  const h = c.req.header('x-tenant-id')
  const n = h ? Number(h) : undefined
  return Number.isFinite(n) ? n : undefined
}

async function getTicket(c: any, id: number) {
  const t = await db.select().from(tickets).where(eq(tickets.id, id))
  return t[0]
}

async function getTeam(id: number) {
  const t = await db.select().from(teams).where(eq(teams.id, id))
  return t[0]
}

async function memberAgentsForTeam(teamId: number) {
  // all active members + their user rows (we assume role 'agent' in users.role)
  const ms = await db
    .select({
      userId: teamMembers.userId,
      isActive: teamMembers.isActive,
      role: teamMembers.role,
    })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, teamId))
  if (!ms.length) return []

  const ids = ms.filter(m => m.isActive).map(m => m.userId)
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

  // Only agents are eligible
  const agents = us.filter(u => u.role === 'agent')
  return agents
}

async function currentWorkloadForAgents(agentIds: number[], teamId?: number) {
  if (!agentIds.length) return new Map<number, number>()
  // Workload: open/in_progress/waiting_response tickets assigned to the agent (and team if provided)
  const statuses = ['open', 'in_progress', 'waiting_response']
  const res = await db.execute(sql/*sql*/`
    SELECT assigned_to_id AS agent_id, COUNT(*)::int AS c
    FROM tickets
    WHERE assigned_to_id = ANY(ARRAY[${sql.join(agentIds.map(id => sql`${id}`), sql`, `)}]::int4[])
      ${teamId ? sql`AND assigned_to_team_id = ${teamId}` : sql``}
      AND status = ANY(ARRAY[${sql.join(statuses.map(s => sql`${s}`), sql`, `)}]::text[])
    GROUP BY assigned_to_id
  `)
  const m = new Map<number, number>()
  for (const row of (res as any).rows ?? []) {
    m.set(Number(row.agent_id), Number(row.c))
  }
  // fill zeros
  for (const id of agentIds) if (!m.has(id)) m.set(id, 0)
  return m
}

// If you have ticketActivity, use this to log. Otherwise, it's a no-op.
// async function logActivity(ticketId: number, userId: number | null, action: string, oldVal?: string, newVal?: string, metadata?: any) {
//   await db.insert(ticketActivity).values({
//     ticketId,
//     userId,
//     action,
//     oldValue: oldVal ?? null,
//     newValue: newVal ?? null,
//     metadata: metadata ? sql.json(metadata) : null,
//   })
// }

/** Pick least-loaded eligible agent in a team */
async function pickAgentLeastLoaded(teamId: number, respectCapacity: boolean) {
  const t = await getTeam(teamId)
  if (!t) return null

  const agents = await memberAgentsForTeam(teamId)
  if (!agents.length) return null

  const agentIds = agents.map(a => a.id as number)
  const workloads = await currentWorkloadForAgents(agentIds, teamId)

  // Optionally respect team.maxTicketCapacity (total tickets across team)
  if (respectCapacity && t.maxTicketCapacity != null) {
    const teamLoadRes = await db.execute(sql/*sql*/`
      SELECT COUNT(*)::int AS c
      FROM tickets
      WHERE assigned_to_team_id = ${teamId} AND status IN ('open','in_progress','waiting_response')
    `)
    const teamLoad = Number((teamLoadRes as any).rows?.[0]?.c ?? 0)
    if (teamLoad >= Number(t.maxTicketCapacity)) {
      return null // at capacity
    }
  }

  // Choose agent with min workload; tie-break by smallest user id
  let best: { id: number, load: number } | null = null
  for (const id of agentIds) {
    const load = workloads.get(id) ?? 0
    if (!best || load < best.load || (load === best.load && id < best.id)) {
      best = { id, load }
    }
  }
  return best ? best.id : null
}

/** ---------- Endpoints ---------- */

/**
 * POST /api/tickets/:id/auto-assign
 * Body: { teamId?, strategy='least_loaded', respectCapacity=true }
 * Role: agent or admin
 */
r.post('/api/tickets/:id/auto-assign',
  requireAuth,
  requireRole('agent' as any),
  zValidator('json', autoAssignSchema),
  async (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) return c.json({ error: 'Invalid id' }, 400)

    const body = c.req.valid('json')
    const t = await getTicket(c, id)
    if (!t) return c.json({ error: 'Ticket not found' }, 404)

    const targetTeamId = body.teamId ?? (t as any).assignedToTeamId ?? (t as any).assigned_to_team_id
    if (!targetTeamId) {
      return c.json({ error: 'No team provided and ticket has no team assigned' }, 400)
    }

    const agentId = await pickAgentLeastLoaded(targetTeamId, body.respectCapacity)
    if (!agentId) {
      return c.json({ error: 'No eligible agent available (team empty or at capacity)' }, 409)
    }

    // Update ticket assignment
    const res = await db.update(tickets).set({
      assignedToTeamId: targetTeamId as any,
      assignedToId: agentId as any,
      updatedAt: sql`now()`,
    }).where(eq(tickets.id, id)).returning()

    // await logActivity(id, getUser(c)?.id ?? null, 'assigned', JSON.stringify({ prev: t }), JSON.stringify({ teamId: targetTeamId, agentId }))

    return c.json({ assignedToTeamId: targetTeamId, assignedToId: agentId, ticket: res[0] })
  }
)

/**
 * POST /api/teams/:teamId/assign-ticket
 * Body: { ticketId }
 * Assign ticket to team (no agent). Role: agent or admin (consider restricting to manager/admin later)
 */
r.post('/api/teams/:teamId/assign-ticket',
  requireAuth,
  requireRole('agent' as any),
  zValidator('json', z.object({ ticketId: z.number() })),
  async (c) => {
    const teamId = Number(c.req.param('teamId'))
    const { ticketId } = c.req.valid('json')
    if (!Number.isFinite(teamId) || !Number.isFinite(ticketId)) return c.json({ error: 'Invalid ids' }, 400)

    const tkt = await getTicket(c, ticketId)
    if (!tkt) return c.json({ error: 'Ticket not found' }, 404)

    // set team, clear agent
    const res = await db.update(tickets).set({
      assignedToTeamId: teamId as any,
      assignedToId: null as any,
      updatedAt: sql`now()`,
    }).where(eq(tickets.id, ticketId)).returning()

    // await logActivity(ticketId, getUser(c)?.id ?? null, 'assigned_to_team', JSON.stringify({ prevTeam: (tkt as any).assignedToTeamId }), JSON.stringify({ teamId }))

    return c.json({ assignedToTeamId: teamId, assignedToId: null, ticket: res[0] })
  }
)

/**
 * POST /api/tickets/:id/reassign
 * Body: { agentId? | teamId?, reason? }
 * Role: agent or admin (you may require admin for cross-team moves)
 */
r.post('/api/tickets/:id/reassign',
  requireAuth,
  requireRole('agent' as any),
  zValidator('json', reassignSchema),
  async (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) return c.json({ error: 'Invalid id' }, 400)
    const body = c.req.valid('json')
    const t = await getTicket(c, id)
    if (!t) return c.json({ error: 'Ticket not found' }, 404)

    let update: any = { updatedAt: sql`now()` }
    if (body.agentId) {
      update.assignedToId = body.agentId
      // Keep team as-is
    } else if (body.teamId) {
      update.assignedToTeamId = body.teamId
      update.assignedToId = null
    }

    const res = await db.update(tickets).set(update).where(eq(tickets.id, id)).returning()

    // await logActivity(id, getUser(c)?.id ?? null, 'reassigned', undefined, JSON.stringify(update), body.reason ? { reason: body.reason } : undefined)

    return c.json({ success: true, ticket: res[0] })
  }
)

/**
 * POST /api/tickets/bulk-assign
 * Body: { ticketIds: number[], agentId? | teamId? }
 * Role: admin (recommended) — here we allow admin only to avoid mass mistakes
 */
r.post('/api/tickets/bulk-assign',
  requireAuth,
  requireRole('admin'),
  zValidator('json', bulkAssignSchema),
  async (c) => {
    const { ticketIds, agentId, teamId } = c.req.valid('json')

    const result = await db.transaction(async (tx) => {
      let updated = 0
      if (agentId) {
        const res = await tx.update(tickets)
          .set({ assignedToId: agentId as any, updatedAt: sql`now()` })
          .where(inArray(tickets.id, ticketIds))
          .returning({ id: tickets.id })
        updated = res.length
        // You can loop and log activities if you want (beware of performance).
      } else if (teamId) {
        const res = await tx.update(tickets)
          .set({ assignedToTeamId: teamId as any, assignedToId: null as any, updatedAt: sql`now()` })
          .where(inArray(tickets.id, ticketIds))
          .returning({ id: tickets.id })
        updated = res.length
      }
      return { updated }
    })

    return c.json({ success: true, ...result })
  }
)

export default r