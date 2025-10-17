// backend/src/routes/agents.ts
import { Hono } from 'hono'
import { and, eq, ilike, or, sql } from 'drizzle-orm'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../db/index.js'

// Adjust to your schema file names
import { users } from '../db/schema.js'
import { teamMembers } from '../db/schema.teams.js'

import { requireAuth, getUser } from '../middleware/auth.js'

type AgentLite = { id: number; name: string | null; email: string }

const querySchema = z.object({
  query: z.string().trim().min(1).optional(),               // search string
  limit: z.coerce.number().int().positive().max(25).default(10).optional(),
  excludeTeamId: z.coerce.number().int().positive().optional(),
})

const r = new Hono()

r.get(
  '/',
  requireAuth,
  zValidator('query', querySchema),
  async (c) => {
    const me = getUser(c)
    const q = c.req.valid('query')
    const limit = q.limit ?? 10
    const search = q.query ?? ''

    // If excluding members of a team, require admin or that team's active manager.
    if (q.excludeTeamId && me.role !== 'admin') {
      const mgr = await db
        .select({ ok: sql<number>`1`.as('ok') })
        .from(teamMembers)
        .where(and(
          eq(teamMembers.teamId, q.excludeTeamId),
          eq(teamMembers.userId, me.id),
          eq(teamMembers.role, 'manager'),
          eq(teamMembers.isActive, true),
        ))
        .limit(1)

      if (mgr.length === 0) {
        return c.json({ error: 'Forbidden' }, 403)
      }
    }

    // Base: only AGENTS (you can also include admins by expanding this filter)
    let whereExpr: any = eq(users.role, 'agent')

    if (search) {
      const like = `%${search}%`
      whereExpr = and(
        whereExpr,
        or(ilike(users.name, like), ilike(users.email, like)),
      )
    }

    if (q.excludeTeamId) {
      // Exclude users already in the given team
      whereExpr = and(
        whereExpr,
        sql`NOT EXISTS (
          SELECT 1
          FROM ${teamMembers} tm
          WHERE tm.team_id = ${q.excludeTeamId}
            AND tm.user_id = ${users.id}
        )`,
      )
    }

    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
      })
      .from(users)
      .where(whereExpr)
      // Order by name (fallback to email if name is null)
      .orderBy(sql`COALESCE(${users.name}, ${users.email})`)
      .limit(limit)

    const items: AgentLite[] = rows.map((u) => ({
      id: u.id,
      name: u.name ?? null,
      email: u.email,
    }))

    return c.json({ items })
  }
)

export default r
