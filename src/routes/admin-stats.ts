// src/routes/admin-stats.ts
import { Hono } from 'hono'
import { db } from '../db/index.js'
import { and, count, eq, sql } from 'drizzle-orm'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { users } from '../db/schema.js' // adjust paths
import { tickets } from '../db/schema.tickets.js'
import { teams } from '../db/schema.teams.js'
import { articles } from '../db/schema.kb.js'

export const adminStats = new Hono()

// Admin guard for all handlers
adminStats.use('*', requireAuth, requireRole('admin'))

adminStats.get('/', async (c) => {
  // Users
  const totalUsers = await db.select({ n: count() }).from(users)
  const byRoleRows = await db
    .select({ role: users.role, n: count() })
    .from(users)
    .groupBy(users.role)

  const usersPayload = {
    total: Number(totalUsers[0]?.n ?? 0),
    byRole: byRoleRows.reduce((acc: any, r) => ((acc[r.role ?? 'user'] = Number(r.n)), acc), {}),
    active: undefined as number | undefined, // fill if you track isActive
  }

  // Tickets by status/priority
  const tTotal = await db.select({ n: count() }).from(tickets)
  const byStatus = await db
    .select({ status: tickets.status, n: count() })
    .from(tickets)
    .groupBy(tickets.status)
  const byPriority = await db
    .select({ priority: tickets.priority, n: count() })
    .from(tickets)
    .groupBy(tickets.priority)

  // Tickets last 7 days (created/resolved)
  const last7Created = await db.execute<{ date: string; count: number }>(sql`
    SELECT to_char(date_trunc('day', ${tickets.createdAt}), 'YYYY-MM-DD') AS date, count(*)::int AS count
    FROM ${tickets}
    WHERE ${tickets.createdAt} >= now() - interval '7 days'
    GROUP BY 1
    ORDER BY 1
  `)
  const last7Resolved = await db.execute<{ date: string; count: number }>(sql`
    SELECT to_char(date_trunc('day', ${tickets.resolvedAt}), 'YYYY-MM-DD') AS date, count(*)::int AS count
    FROM ${tickets}
    WHERE ${tickets.resolvedAt} IS NOT NULL AND ${tickets.resolvedAt} >= now() - interval '7 days'
    GROUP BY 1
    ORDER BY 1
  `)

  // Teams
  const teamsTotal = await db.select({ n: count() }).from(teams)
  // If you have isActive:
  // const activeTeams = await db.select({ n: count() }).from(teams).where(eq(teams.isActive, true))

  // KB
  const kbTotals = await db
    .select({
      total: count(),
    })
    .from(articles)

  const kbPublished = await db
    .select({ n: count() })
    .from(articles)
    .where(eq(articles.isPublished, true))

  const payload = {
    users: usersPayload,
    tickets: {
      total: Number(tTotal[0]?.n ?? 0),
      byStatus: byStatus.reduce((acc: any, r) => ((acc[r.status ?? 'open'] = Number(r.n)), acc), {}),
      byPriority: byPriority.reduce((acc: any, r) => ((acc[r.priority ?? 'medium'] = Number(r.n)), acc), {}),
      last7Days: {
        created: last7Created.rows ?? [],
        resolved: last7Resolved.rows ?? [],
      },
    },
    teams: {
      total: Number(teamsTotal[0]?.n ?? 0),
      // active: Number(activeTeams[0]?.n ?? 0),
    },
    kb: {
      articles: Number(kbTotals[0]?.total ?? 0),
      published: Number(kbPublished[0]?.n ?? 0),
      // viewsLast7Days: add if you track daily views
    },
  }

  return c.json(payload)
})
