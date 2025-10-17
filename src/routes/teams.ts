// backend/src/routes/teams.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { teams, teamMembers } from '../db/schema.teams.js'
import { users } from '../db/schema.js'
import {
  createTeamSchema,
  updateTeamSchema,
  teamIdSchema,
  addMemberSchema,
  memberPathSchema,
  updateMemberSchema,
} from '../validators/team.js'
import { listTeamsQuerySchema } from '../validators/teamList.js'
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import {
  and,
  desc,
  eq,
  ilike,
  sql,
  or,
  inArray,
  asc,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

const r = new Hono()

/** Slugify helper */
function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '')
}

/** Guard: admin OR active team manager */
async function isAdminOrManager(c: any, teamId: number) {
  const me = getUser(c)
  if (!me) return false
  if (me.role === 'admin') return true
  const rows = await db
    .select({ role: teamMembers.role, isActive: teamMembers.isActive })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, me.id)))
  return !!rows[0] && rows[0].role === 'manager' && rows[0].isActive === true
}

/** --- LIST TEAMS (search/filter/paginate) --- */
r.get('/', requireAuth, zValidator('query', listTeamsQuerySchema), async (c) => {
  try {
    const { q, isActive } = c.req.valid('query')
    const page = c.req.valid('query').page ?? 1
    const limit = Math.min(c.req.valid('query').limit ?? 20, 100)
    const offset = (page - 1) * limit

    const tenantHeader = c.req.header('x-tenant-id')
    const tenantId = tenantHeader ? Number(tenantHeader) : undefined

    const wheres: any[] = []
    if (tenantId && !Number.isNaN(tenantId)) wheres.push(eq(teams.tenantId, tenantId))
    if (typeof isActive !== 'undefined' && (isActive as any) !== 'all') {
      wheres.push(eq(teams.isActive, isActive === 'true'))
    }
    if (q && q.length) {
      const like = `%${q}%`
      wheres.push(or(ilike(teams.name, like), ilike(teams.description, like)))
    }

    const totalRows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(teams)
      .where(wheres.length ? and(...wheres) : undefined)
    const total = totalRows[0]?.count ?? 0

    // Proper aliasing for teamMembers
    const tm = alias(teamMembers, 'tm')

    const rows = await db
      .select({
        id: teams.id,
        tenantId: teams.tenantId,
        name: teams.name,
        slug: teams.slug,
        description: teams.description,
        email: teams.email,
        isActive: teams.isActive,
        maxTicketCapacity: teams.maxTicketCapacity,
        createdAt: teams.createdAt,
        updatedAt: teams.updatedAt,
        memberCount: sql<number>`count(${tm.userId})::int`,
      })
      .from(teams)
      .leftJoin(tm, eq(teams.id, tm.teamId))
      .where(wheres.length ? and(...wheres) : undefined)
      .groupBy(
        teams.id,
        teams.tenantId,
        teams.name,
        teams.slug,
        teams.description,
        teams.email,
        teams.isActive,
        teams.maxTicketCapacity,
        teams.createdAt,
        teams.updatedAt,
      )
      .orderBy(desc(teams.createdAt))
      .limit(limit)
      .offset(offset)

    return c.json({ items: rows, page, limit, total })
  } catch (err) {
    console.error('List teams error', err)
    return c.json({ error: 'Failed to list teams' }, 500)
  }
})

/** --- CREATE TEAM (admin) --- */
r.post(
  '/',
  requireAuth,
  requireRole('admin'),
  zValidator('json', createTeamSchema),
  async (c) => {
    try {
      const body = c.req.valid('json')
      const slug = slugify(body.name)
      const tenantHeader = c.req.header('x-tenant-id')
      const tenantId =
        (tenantHeader ? Number(tenantHeader) : undefined) ??
        (body as any).tenantId ??
        null

      if (tenantId !== null && typeof tenantId !== 'undefined' && !Number.isNaN(tenantId)) {
        const existing = await db
          .select({ id: teams.id })
          .from(teams)
          .where(and(eq(teams.tenantId, tenantId), eq(teams.slug, slug)))
        if (existing.length) return c.json({ error: 'Team slug already exists in this tenant' }, 409)
      }

      const values = {
        tenantId,
        name: body.name,
        slug,
        description: body.description ?? null,
        email: body.email ?? null,
        maxTicketCapacity: body.maxTicketCapacity ?? null,
      }
      const res = await db.insert(teams).values(values).returning()
      return c.json(res[0])
    } catch (err: any) {
      if (String(err?.message || '').includes('uq_teams_tenant_slug')) {
        return c.json({ error: 'Team slug already exists in this tenant' }, 409)
      }
      console.error('Create team error', err)
      return c.json({ error: 'Failed to create team' }, 500)
    }
  },
)

/** --- GET TEAM --- */
r.get('/:id', requireAuth, zValidator('param', teamIdSchema), async (c) => {
  try {
    const { id } = c.req.valid('param') as { id: number }
    const row = await db.select().from(teams).where(eq(teams.id, id))
    if (!row.length) return c.json({ error: 'Not found' }, 404)
    return c.json(row[0])
  } catch (err) {
    console.error('Get team error', err)
    return c.json({ error: 'Failed to fetch team' }, 500)
  }
})

/** --- UPDATE TEAM (admin OR active manager) --- */
r.patch(
  '/:id',
  requireAuth,
  zValidator('param', teamIdSchema),
  zValidator('json', updateTeamSchema),
  async (c) => {
    try {
      const { id } = c.req.valid('param') as { id: number }
      if (!(await isAdminOrManager(c, id))) return c.json({ error: 'Forbidden' }, 403)

      const body = c.req.valid('json') as any
      if (body.name) {
        body.slug = slugify(body.name)
        const current = await db.select().from(teams).where(eq(teams.id, id))
        if (!current.length) return c.json({ error: 'Not found' }, 404)
        const t = current[0] as any
        if (t.tenantId != null && body.slug) {
          const dup = await db
            .select({ id: teams.id })
            .from(teams)
            .where(and(eq(teams.tenantId, t.tenantId), eq(teams.slug, body.slug), sql`${teams.id} <> ${id}`))
          if (dup.length) return c.json({ error: 'Team slug already exists in this tenant' }, 409)
        }
      }

      const res = await db
        .update(teams)
        .set({ ...body, updatedAt: sql`now()` })
        .where(eq(teams.id, id))
        .returning()
      if (!res.length) return c.json({ error: 'Not found' }, 404)
      return c.json(res[0])
    } catch (err: any) {
      if (String(err?.message || '').includes('uq_teams_tenant_slug')) {
        return c.json({ error: 'Team slug already exists in this tenant' }, 409)
      }
      console.error('Update team error', err)
      return c.json({ error: 'Failed to update team' }, 500)
    }
  },
)

/** --- DELETE TEAM (admin) --- */
r.delete('/:id', requireAuth, requireRole('admin'), zValidator('param', teamIdSchema), async (c) => {
  try {
    const { id } = c.req.valid('param') as { id: number }
    await db.delete(teamMembers).where(eq(teamMembers.teamId, id))
    const res = await db.delete(teams).where(eq(teams.id, id)).returning()
    if (!res.length) return c.json({ error: 'Not found' }, 404)
    return c.json({ success: true })
  } catch (err) {
    console.error('Delete team error', err)
    return c.json({ error: 'Failed to delete team' }, 500)
  }
})

/** --- TEAM STATS --- */
r.get('/:id/stats', requireAuth, zValidator('param', teamIdSchema), async (c) => {
  try {
    const { id } = c.req.valid('param') as { id: number }
    const t = await db.select({ id: teams.id }).from(teams).where(eq(teams.id, id))
    if (!t.length) return c.json({ error: 'Not found' }, 404)

    const membersRow = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, id))
    const memberCount = membersRow[0]?.count ?? 0

    const counts = await db.execute(sql/*sql*/`
      SELECT status, COUNT(*)::int AS c
      FROM tickets
      WHERE assigned_to_team_id = ${id}
      GROUP BY status
    `)

    const ticketCounts: Record<string, number> = {
      open: 0,
      in_progress: 0,
      waiting_response: 0,
      resolved: 0,
      closed: 0,
      total: 0,
    }
    for (const row of (counts as any).rows ?? []) {
      ticketCounts[row.status] = Number(row.c)
      if (ticketCounts.total !== undefined) {
        ticketCounts.total += Number(row.c)
      }
    }

    return c.json({ memberCount, ticketCounts })
  } catch (err) {
    console.error('Team stats error', err)
    return c.json({ error: 'Failed to compute stats' }, 500)
  }
})

/** ------- MEMBERS ------- */

/** List members (returns joined user) */
r.get('/:id/members', requireAuth, zValidator('param', teamIdSchema), async (c) => {
  try {
    const { id } = c.req.valid('param') as { id: number }
    const rows = await db
      .select({
        id: teamMembers.id,
        userId: teamMembers.userId,
        role: teamMembers.role,
        isActive: teamMembers.isActive,
        joinedAt: teamMembers.joinedAt,
      })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, id))

    const userIds = rows.map((r) => r.userId)
    const userRows = userIds.length ? await db.select().from(users).where(inArray(users.id, userIds)) : []
    const usersById = Object.fromEntries(userRows.map((u: any) => [u.id, u]))
    const out = rows.map((m: any) => ({
      ...m,
      user: usersById[m.userId]
        ? {
            id: usersById[m.userId].id,
            name: usersById[m.userId].name ?? null,
            email: usersById[m.userId].email,
            role: usersById[m.userId].role,
          }
        : null,
    }))
    return c.json(out)
  } catch (err) {
    console.error('List team members error', err)
    return c.json({ error: 'Failed to list members' }, 500)
  }
})

/** Add member (admin OR active manager); returns joined user shape */
r.post(
  '/:id/members',
  requireAuth,
  zValidator('param', teamIdSchema),
  zValidator('json', addMemberSchema),
  async (c) => {
    try {
      const { id } = c.req.valid('param') as { id: number }
      if (!(await isAdminOrManager(c, id))) return c.json({ error: 'Forbidden' }, 403)

      const body = c.req.valid('json') as any
      const { userId } = body
      const role = (body.role as 'manager' | 'member') ?? 'member'

      // Team exists?
      const team = await db.select().from(teams).where(eq(teams.id, id))
      if (!team.length) return c.json({ error: 'Team not found' }, 404)

      // User exists?
      const uRows = await db.select().from(users).where(eq(users.id, userId))
      const u = uRows[0]
      if (!u) return c.json({ error: 'User not found' }, 404)

      // Only agent or admin may be added to a team
      if (u.role !== 'agent' && u.role !== 'admin') {
        return c.json({ error: 'Only agent/admin can be added to a team' }, 422)
      }

      // Avoid duplicates
      const exists = await db
        .select()
        .from(teamMembers)
        .where(and(eq(teamMembers.teamId, id), eq(teamMembers.userId, userId)))
      if (exists.length) return c.json({ error: 'User already a member' }, 409)

      // Create as active by default
      const [created] = await db
        .insert(teamMembers)
        .values({ teamId: id, userId, role, isActive: true })
        .returning()

      if (!created) {
        return c.json({ error: 'Failed to create member' }, 500)
      }

      return c.json(
        {
          id: created.id,
          userId: created.userId,
          role: created.role,
          isActive: created.isActive,
          joinedAt: created.joinedAt,
          user: { id: u.id, name: u.name ?? null, email: u.email, role: u.role },
        },
        201,
      )
    } catch (err) {
      console.error('Add member error', err)
      return c.json({ error: 'Failed to add member' }, 500)
    }
  },
)

/** Update member role or active (admin OR active manager); returns joined user shape */
r.patch(
  '/:id/members/:userId',
  requireAuth,
  zValidator('param', memberPathSchema),
  zValidator('json', updateMemberSchema),
  async (c) => {
    try {
      const { id, userId } = c.req.valid('param') as { id: number; userId: number }
      if (!(await isAdminOrManager(c, id))) return c.json({ error: 'Forbidden' }, 403)

      const body = c.req.valid('json') as any
      const patch: any = { updatedAt: sql`now()` }
      if (typeof body.role !== 'undefined') patch.role = body.role
      if (typeof body.isActive !== 'undefined') patch.isActive = body.isActive

      const [updated] = await db
        .update(teamMembers)
        .set(patch)
        .where(and(eq(teamMembers.teamId, id), eq(teamMembers.userId, userId)))
        .returning()
      if (!updated) return c.json({ error: 'Not found' }, 404)

      const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1)

      return c.json({
        id: updated.id,
        userId: updated.userId,
        role: updated.role,
        isActive: updated.isActive,
        joinedAt: updated.joinedAt,
        user: u ? { id: u.id, name: u.name ?? null, email: u.email, role: u.role } : null,
      })
    } catch (err) {
      console.error('Update member error', err)
      return c.json({ error: 'Failed to update member' }, 500)
    }
  },
)

/** Remove member (admin OR active manager) */
r.delete('/:id/members/:userId', requireAuth, zValidator('param', memberPathSchema), async (c) => {
  try {
    const { id, userId } = c.req.valid('param') as { id: number; userId: number }
    if (!(await isAdminOrManager(c, id))) return c.json({ error: 'Forbidden' }, 403)

    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, id), eq(teamMembers.userId, userId)))
    return c.json({ success: true })
  } catch (err) {
    console.error('Remove member error', err)
    return c.json({ error: 'Failed to remove member' }, 500)
  }
})

/** Member workload (tickets assigned to this user within this team) */
r.get('/:id/members/:userId/workload', requireAuth, zValidator('param', memberPathSchema), async (c) => {
  try {
    const { id, userId } = c.req.valid('param') as { id: number; userId: number }

    // ensure membership exists
    const member = await db
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, id), eq(teamMembers.userId, userId)))
    if (!member.length) return c.json({ error: 'Not found' }, 404)

    // Count by status and by priority
    const byStatus = await db.execute(sql/*sql*/`
      SELECT status, COUNT(*)::int AS c
      FROM tickets
      WHERE assigned_to_team_id = ${id} AND assigned_to_id = ${userId}
      GROUP BY status
    `)

    const byPriority = await db.execute(sql/*sql*/`
      SELECT priority, COUNT(*)::int AS c
      FROM tickets
      WHERE assigned_to_team_id = ${id} AND assigned_to_id = ${userId}
      GROUP BY priority
    `)

    const statusCounts: Record<string, number> = {}
    for (const row of (byStatus as any).rows ?? []) statusCounts[row.status] = Number(row.c)

    const priorityCounts: Record<string, number> = {}
    for (const row of (byPriority as any).rows ?? []) priorityCounts[row.priority] = Number(row.c)

    const total =
      Object.values(statusCounts).reduce((a, b) => a + b, 0) ||
      Object.values(priorityCounts).reduce((a, b) => a + b, 0)

    return c.json({ total, statusCounts, priorityCounts })
  } catch (err) {
    console.error('Member workload error', err)
    return c.json({ error: 'Failed to compute workload' }, 500)
  }
})

export default r