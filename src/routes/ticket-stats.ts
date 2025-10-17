// backend/src/routes/ticket-stats.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { requireAuth, getUser } from '../middleware/auth.js'
import { tickets } from '../db/schema.tickets.js'
import { and, between, desc, eq, sql } from 'drizzle-orm'
import z from 'zod'

const r = new Hono()

// --- validators (simple shapes) ---
export const statsQuerySchema = z.object({
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
})

export const activityQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(200).optional().default(50),
})

// trends schema
const trendsSchema = z.object({
  granularity: z.enum(['day', 'week', 'month']).default('day'),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  status: z.enum(['open','in_progress','waiting_response','resolved','closed']).optional(),
  assignedToTeamId: z.coerce.number().optional(),
})

// sla schema
const slaSchema = z.object({
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
})

// small helper to compute window
function windowRange(q: { dateFrom?: Date; dateTo?: Date }) {
  const to = q.dateTo ?? new Date()
  const from = q.dateFrom ?? new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
  return { from, to }
}

/**
 * GET /stats
 * Returns totals, breakdown by status/priority, and some averages (first response/resolution)
 */
r.get('/stats', requireAuth, zValidator('query', statsQuerySchema), async (c) => {
  const me = getUser(c)
  const q = c.req.valid('query')
  const { from, to } = windowRange(q)

  // build role-based WHERE (we'll use parameterized sql fragments)
  let whereClause = sql`(t.created_at BETWEEN ${from.toISOString()}::timestamptz AND ${to.toISOString()}::timestamptz)`

  if (me.role === 'user') {
    whereClause = sql`(${whereClause} AND t.created_by_id = ${me.id})`
  } else if (me.role === 'agent') {
    // agent: tickets assigned to them OR assigned to their teams OR created by them
    whereClause = sql`(${whereClause} AND (t.assigned_to_id = ${me.id} OR t.created_by_id = ${me.id} OR t.assigned_to_team_id IN (
      SELECT team_id FROM team_members WHERE user_id = ${me.id} AND is_active = true
    )))`
  }

  const statusCounts = await db.execute<{ status: string | null; total: string }>(sql`
    SELECT t.status, count(*)::text AS total
    FROM tickets t
    WHERE ${whereClause}
    GROUP BY t.status
  `)

  const priorityCounts = await db.execute<{ priority: string | null; total: string }>(sql`
    SELECT t.priority, count(*)::text AS total
    FROM tickets t
    WHERE ${whereClause}
    GROUP BY t.priority
  `)

  const totalRows = await db.execute<{ total: string }>(sql`
    SELECT count(*)::text AS total
    FROM tickets t
    WHERE ${whereClause}
  `)

  const avgRows = await db.execute<{
    avg_first_response_sec: string | null
    avg_resolution_sec: string | null
  }>(sql`
    SELECT
      AVG(EXTRACT(EPOCH FROM (first_response_at - created_at)))::text AS avg_first_response_sec,
      AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)))::text AS avg_resolution_sec
    FROM tickets t
    WHERE ${whereClause}
  `)

  const total = Number((totalRows as any)[0]?.total ?? 0)
  const byStatus: Record<string, number> = {}
  ;(statusCounts as any).forEach((r: any) => {
    if (r.status) byStatus[r.status] = Number(r.total)
  })
  const byPriority: Record<string, number> = {}
  ;(priorityCounts as any).forEach((r: any) => {
    if (r.priority) byPriority[r.priority] = Number(r.total)
  })

  const avgRow = (avgRows as any)[0] ?? {}
  return c.json({
    window: { from: from.toISOString(), to: to.toISOString() },
    role: me.role,
    totals: { all: total, byStatus, byPriority },
    averages: {
      firstResponseSeconds: avgRow.avg_first_response_sec ? Math.round(Number(avgRow.avg_first_response_sec)) : null,
      resolutionSeconds: avgRow.avg_resolution_sec ? Math.round(Number(avgRow.avg_resolution_sec)) : null,
    },
  })
})

/**
 * GET /activity
 * Returns recent ticket_activity rows (role-scoped)
 */
r.get('/activity', requireAuth, zValidator('query', activityQuerySchema), async (c) => {
  const me = getUser(c)
  const q = c.req.valid('query')
  const limit = q.limit ?? 50

  // role-scoped filters
  const where =
    me.role === 'user'
      ? sql`(t.created_by_id = ${me.id})`
      : me.role === 'agent'
      ? sql`(t.assigned_to_id = ${me.id} OR t.assigned_to_team_id IN (SELECT team_id FROM team_members WHERE user_id = ${me.id} AND is_active = true))`
      : sql`TRUE`

  const rows = await db.execute<{
    id: number
    ticket_id: number
    action: string
    created_at: string
    ticket_title: string | null
    ticket_number: string | null
  }>(sql`
    SELECT ta.id, ta.ticket_id, ta.action, ta.created_at,
           t.title AS ticket_title, t.ticket_number
    FROM ticket_activity ta
    JOIN tickets t ON t.id = ta.ticket_id
    WHERE ${where}
    ORDER BY ta.created_at DESC
    LIMIT ${limit}
  `)

  return c.json({
    items: (rows as any).map((r: any) => ({
      id: r.id,
      ticketId: Number(r.ticket_id),
      ticketNumber: r.ticket_number,
      ticketTitle: r.ticket_title,
      action: r.action,
      at: r.created_at,
    })),
  })
})

/**
 * GET /trends
 * Returns a time-series of ticket creation counts bucketed by day/week/month.
 */
r.get('/trends', requireAuth, zValidator('query', trendsSchema), async (c) => {
  const q = c.req.valid('query')
  const me = getUser(c)

  const to = q.dateTo ? new Date(q.dateTo) : new Date()
  const from = q.dateFrom ? new Date(q.dateFrom) : new Date(to.getTime() - 29 * 86400000)

  // choose bucket expression (uses series.d as the point)
  const bucketExpr =
    q.granularity === 'month'
      ? sql`date_trunc('month', d)`
      : q.granularity === 'week'
      ? sql`date_trunc('week', d)`
      : sql`date_trunc('day', d)`

  const fmt = q.granularity === 'month' ? 'YYYY-MM' : q.granularity === 'week' ? 'IYYY-"W"IW' : 'YYYY-MM-DD'

  // optional filters (status, team)
  const filters: any[] = []
  if (q.status) filters.push(sql`t.status = ${q.status}`)
  if (q.assignedToTeamId) filters.push(sql`t.assigned_to_team_id = ${q.assignedToTeamId}`)

  // role scoping: users see their tickets; agents see assigned/team tickets
  if (me.role === 'user') {
    filters.push(sql`t.created_by_id = ${me.id}`)
  } else if (me.role === 'agent') {
    filters.push(
      sql`(t.assigned_to_id = ${me.id} OR t.assigned_to_team_id IN (SELECT team_id FROM team_members WHERE user_id = ${me.id} AND is_active = true))`
    )
  }

  const filterSql = filters.length ? sql.join(filters, sql` AND `) : sql`TRUE`

  // Generate series and left-join aggregated counts
  const res = await db.execute<{ bucket: string; count: string }>(sql`
    WITH series AS (
      SELECT generate_series(${from.toISOString()}::timestamp, ${to.toISOString()}::timestamp, '1 day'::interval) AS d
    ),
    agg AS (
      SELECT ${bucketExpr} AS bucket, COUNT(*)::text AS count
      FROM tickets t
      WHERE t.created_at >= ${from.toISOString()}::timestamp
        AND t.created_at <= ${to.toISOString()}::timestamp
        AND ${filterSql}
      GROUP BY 1
    )
    SELECT to_char(${bucketExpr}, ${fmt}) AS bucket,
           COALESCE((SELECT count FROM agg WHERE agg.bucket = ${bucketExpr}), '0') AS count
    FROM series
    GROUP BY 1
    ORDER BY 1
  `)

  // db.execute returns an array of rows
  const items = (res as any ?? []).map((r: any) => ({
    bucket: r.bucket,
    count: Number(r.count ?? 0),
  }))

  return c.json({ items, granularity: q.granularity, dateFrom: from.toISOString(), dateTo: to.toISOString() })
})

/**
 * GET /sla
 * Returns SLA at-risk/breached counts using ticket_categories' sla fields (if present)
 */
r.get('/sla', requireAuth, zValidator('query', slaSchema), async (c) => {
  const q = c.req.valid('query')
  const to = q.dateTo ? new Date(q.dateTo) : new Date()
  const from = q.dateFrom ? new Date(q.dateFrom) : new Date(to.getTime() - 29 * 86400000)

  const res = await db.execute<{ metric: string; total: string }>(sql`
    WITH base AS (
      SELECT
        t.id, t.created_at, t.first_response_at, t.resolved_at, t.status,
        tc.sla_response_time, tc.sla_resolution_time
      FROM tickets t
      LEFT JOIN ticket_categories tc ON tc.id = t.category_id
      WHERE t.created_at >= ${from.toISOString()}::timestamp
        AND t.created_at <= ${to.toISOString()}::timestamp
    ),
    response_metrics AS (
      SELECT 'response_breached'::text AS metric, COUNT(*)::text AS total
      FROM base
      WHERE sla_response_time IS NOT NULL
        AND first_response_at IS NOT NULL
        AND (EXTRACT(EPOCH FROM (first_response_at - created_at)) / 60.0) > sla_response_time

      UNION ALL

      SELECT 'response_at_risk'::text AS metric, COUNT(*)::text AS total
      FROM base
      WHERE sla_response_time IS NOT NULL
        AND first_response_at IS NULL
        AND (EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0) > (0.8 * sla_response_time)
    ),
    resolution_metrics AS (
      SELECT 'resolution_breached'::text AS metric, COUNT(*)::text AS total
      FROM base
      WHERE sla_resolution_time IS NOT NULL
        AND resolved_at IS NOT NULL
        AND (EXTRACT(EPOCH FROM (resolved_at - created_at)) / 60.0) > sla_resolution_time

      UNION ALL

      SELECT 'resolution_at_risk'::text AS metric, COUNT(*)::text AS total
      FROM base
      WHERE sla_resolution_time IS NOT NULL
        AND resolved_at IS NULL
        AND status IN ('open','in_progress','waiting_response')
        AND (EXTRACT(EPOCH FROM (NOW() - created_at)) / 60.0) > (0.8 * sla_resolution_time)
    )
    SELECT metric, total FROM response_metrics
    UNION ALL
    SELECT metric, total FROM resolution_metrics
  `)

  const metrics = Object.fromEntries((res as any ?? []).map((r: any) => [r.metric, Number(r.total ?? 0)]))
  return c.json({
    dateFrom: from.toISOString(),
    dateTo: to.toISOString(),
    metrics: {
      response: {
        atRisk: metrics['response_at_risk'] ?? 0,
        breached: metrics['response_breached'] ?? 0,
      },
      resolution: {
        atRisk: metrics['resolution_at_risk'] ?? 0,
        breached: metrics['resolution_breached'] ?? 0,
      },
    },
  })
})

export default r