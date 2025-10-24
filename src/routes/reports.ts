import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, between, desc, eq, sql, isNotNull } from 'drizzle-orm'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { dateRangeQuery, trendsQuery, idParam } from '../validators/reports.js'
import { db } from '../db/index.js'

// Schemas
import { tickets } from '../db/schema.tickets.js'
import { users } from '../db/schema.js'
import { teams, teamMembers } from '../db/schema.teams.js'
import { articles } from '../db/schema.kb.js'
import { kbArticleFeedback } from '../db/schema.kbFeedback.js'

let ticketRatings: any = null
try {
  ticketRatings = (await import('../db/schema.ticketRatings.js')).ticketRatings
} catch {
  /* optional table not present */
}

// Helpers
function parseWindow(q: { dateFrom?: string; dateTo?: string }) {
  const to = q.dateTo ? new Date(q.dateTo) : new Date()
  const from = q.dateFrom ? new Date(q.dateFrom) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
  return { from, to }
}

function asCSV(rows: any[]): string {
  if (!rows.length) return ''
  const headers = Object.keys(rows[0])
  const esc = (v: any) => {
    if (v == null) return ''
    const s = String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n')
}

const r = new Hono()

// Admin-only reports
r.use('*', requireAuth, requireRole('admin'))

// --- Tickets Summary ---
r.get('/tickets/summary', zValidator('query', dateRangeQuery), async (c) => {
  const { dateFrom, dateTo, teamId, agentId, format } = c.req.valid('query')
  const { from, to } = parseWindow({ dateFrom, dateTo })

  const preds: any[] = [between(tickets.createdAt, from, to)]
  if (teamId) preds.push(eq(tickets.assignedToTeamId, teamId))
  if (agentId) preds.push(eq(tickets.assignedToId, agentId))

  const totalResult = await db
    .select({ total: sql<number>`COUNT(*)` })
    .from(tickets)
    .where(and(...preds))

  const total = totalResult[0]?.total ?? 0

  const byStatus = await db
    .select({ status: tickets.status, total: sql<number>`COUNT(*)` })
    .from(tickets)
    .where(and(...preds))
    .groupBy(tickets.status)

  const byPriority = await db
    .select({ priority: tickets.priority, total: sql<number>`COUNT(*)` })
    .from(tickets)
    .where(and(...preds))
    .groupBy(tickets.priority)

  const avgResult = await db
    .select({
      firstResp: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.firstResponseAt} - ${tickets.createdAt})))`,
      resolution: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.resolvedAt} - ${tickets.createdAt})))`,
    })
    .from(tickets)
    .where(and(...preds, isNotNull(tickets.createdAt)))

  const avgRow = avgResult[0]

  const payload = {
    window: { from: from.toISOString(), to: to.toISOString() },
    totals: {
      all: Number(total ?? 0),
      byStatus: Object.fromEntries((byStatus as any[]).map(r => [r.status, Number(r.total)])),
      byPriority: Object.fromEntries((byPriority as any[]).map(r => [r.priority, Number(r.total)])),
    },
    averages: {
      firstResponseSeconds: avgRow?.firstResp != null ? Math.round(Number(avgRow.firstResp)) : null,
      resolutionSeconds: avgRow?.resolution != null ? Math.round(Number(avgRow.resolution)) : null,
    },
  }

  if (format === 'csv') {
    const flat = [
      { metric: 'total', value: payload.totals.all },
      ...Object.entries(payload.totals.byStatus).map(([k, v]) => ({ metric: `status:${k}`, value: v })),
      ...Object.entries(payload.totals.byPriority).map(([k, v]) => ({ metric: `priority:${k}`, value: v })),
      { metric: 'avg_first_response_seconds', value: payload.averages.firstResponseSeconds ?? '' },
      { metric: 'avg_resolution_seconds', value: payload.averages.resolutionSeconds ?? '' },
    ]
    const csv = asCSV(flat)
    c.header('Content-Type', 'text/csv')
    c.header('Content-Disposition', 'attachment; filename="tickets-summary.csv"')
    return c.body(csv)
  }
  return c.json(payload)
})

// --- Tickets Trends (FIXED: date_trunc unit as string literal) ---
r.get('/tickets/trends', zValidator('query', trendsQuery), async (c) => {
  const { dateFrom, dateTo, groupBy, format } = c.req.valid('query')
  const { from, to } = parseWindow({ dateFrom, dateTo })

  // Use SQL string literal fragments, not identifiers
  const unitSql =
    groupBy === 'week'  ? sql`'week'`  :
    groupBy === 'month' ? sql`'month'` :
                          sql`'day'`

  // If you prefer UTC-bucketed results, wrap createdAt with timezone('UTC', ...)
  const bucket = sql`date_trunc(${unitSql}, ${tickets.createdAt})`

  const rows = await db
    .select({
      bucket,
      total: sql<number>`COUNT(*)`,
      resolved: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('resolved','closed') THEN 1 ELSE 0 END)`,
    })
    .from(tickets)
    .where(between(tickets.createdAt, from, to))
    .groupBy(bucket)
    .orderBy(bucket)

  const items = (rows as any[]).map(r => ({
    bucket: new Date(r.bucket).toISOString(),
    total: Number(r.total ?? 0),
    resolved: Number(r.resolved ?? 0),
  }))

  if (format === 'csv') {
    const csv = asCSV(items)
    c.header('Content-Type', 'text/csv')
    c.header('Content-Disposition', `attachment; filename="tickets-trends-${(groupBy ?? 'day')}.csv"`)
    return c.body(csv)
  }

  return c.json({
    window: { from: from.toISOString(), to: to.toISOString() },
    groupBy: groupBy ?? 'day',
    items,
  })
})

// --- Agents Performance ---
r.get('/agents/performance', async (c) => {
  const rows = await db
    .select({
      agentId: users.id,
      agentName: users.name,
      assigned: sql<number>`COUNT(*)`,
      resolved: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('resolved','closed') THEN 1 ELSE 0 END)`,
      avgFirstResp: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.firstResponseAt} - ${tickets.createdAt})))`,
      avgResolution: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.resolvedAt} - ${tickets.createdAt})))`,
    })
    .from(users)
    .innerJoin(tickets, eq(tickets.assignedToId, users.id))
    .where(eq(users.role, 'agent'))
    .groupBy(users.id, users.name)
    .orderBy(desc(sql`COUNT(*)`))

  const items = (rows as any[]).map(r => ({
    agentId: r.agentId,
    agentName: r.agentName,
    assigned: Number(r.assigned ?? 0),
    resolved: Number(r.resolved ?? 0),
    avgFirstResponseSeconds: r.avgFirstResp != null ? Math.round(Number(r.avgFirstResp)) : null,
    avgResolutionSeconds: r.avgResolution != null ? Math.round(Number(r.avgResolution)) : null,
  }))
  return c.json({ items })
})

r.get('/agents/:id/details', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')

  const aggResult = await db
    .select({
      assigned: sql<number>`COUNT(*)`,
      open: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('open','in_progress','waiting_response') THEN 1 ELSE 0 END)`,
      resolved: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('resolved','closed') THEN 1 ELSE 0 END)`,
      avgFirstResp: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.firstResponseAt} - ${tickets.createdAt})))`,
      avgResolution: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.resolvedAt} - ${tickets.createdAt})))`,
    })
    .from(tickets)
    .where(eq(tickets.assignedToId, id))

  const agg = aggResult[0]

  const recent = await db
    .select({
      id: tickets.id,
      title: tickets.title,
      status: tickets.status,
      priority: tickets.priority,
      createdAt: tickets.createdAt,
      resolvedAt: tickets.resolvedAt,
    })
    .from(tickets)
    .where(eq(tickets.assignedToId, id))
    .orderBy(desc(tickets.createdAt))
    .limit(20)

  return c.json({
    summary: {
      assigned: Number(agg?.assigned ?? 0),
      open: Number(agg?.open ?? 0),
      resolved: Number(agg?.resolved ?? 0),
      avgFirstResponseSeconds: agg?.avgFirstResp != null ? Math.round(Number(agg.avgFirstResp)) : null,
      avgResolutionSeconds: agg?.avgResolution != null ? Math.round(Number(agg.avgResolution)) : null,
    },
    recent,
  })
})

// --- Teams Performance ---
r.get('/teams/performance', async (c) => {
  const rows = await db
    .select({
      teamId: teams.id,
      teamName: teams.name,
      tickets: sql<number>`COUNT(*)`,
      resolved: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('resolved','closed') THEN 1 ELSE 0 END)`,
      avgFirstResp: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.firstResponseAt} - ${tickets.createdAt})))`,
      avgResolution: sql<number>`AVG(EXTRACT(EPOCH FROM (${tickets.resolvedAt} - ${tickets.createdAt})))`,
    })
    .from(teams)
    .leftJoin(tickets, eq(tickets.assignedToTeamId, teams.id))
    .groupBy(teams.id, teams.name)
    .orderBy(desc(sql`COUNT(*)`))

  const items = (rows as any[]).map(r => ({
    teamId: r.teamId,
    teamName: r.teamName,
    tickets: Number(r.tickets ?? 0),
    resolved: Number(r.resolved ?? 0),
    avgFirstResponseSeconds: r.avgFirstResp != null ? Math.round(Number(r.avgFirstResp)) : null,
    avgResolutionSeconds: r.avgResolution != null ? Math.round(Number(r.avgResolution)) : null,
  }))
  return c.json({ items })
})

r.get('/teams/:id/details', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')

  const aggResult = await db
    .select({
      tickets: sql<number>`COUNT(*)`,
      open: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('open','in_progress','waiting_response') THEN 1 ELSE 0 END)`,
      resolved: sql<number>`SUM(CASE WHEN ${tickets.status} IN ('resolved','closed') THEN 1 ELSE 0 END)`,
    })
    .from(tickets)
    .where(eq(tickets.assignedToTeamId, id))

  const agg = aggResult[0]

  const members = await db
    .select({
      userId: teamMembers.userId,
      assigned: sql<number>`COUNT(${tickets.id})`,
    })
    .from(teamMembers)
    .leftJoin(tickets, eq(tickets.assignedToId, teamMembers.userId))
    .where(eq(teamMembers.teamId, id))
    .groupBy(teamMembers.userId)

  return c.json({
    summary: {
      tickets: Number(agg?.tickets ?? 0),
      open: Number(agg?.open ?? 0),
      resolved: Number(agg?.resolved ?? 0),
    },
    members,
  })
})

// --- KB Analytics ---
r.get('/kb/analytics', async (c) => {
  const topViewed = await db
    .select({
      id: articles.id,
      title: articles.title,
      slug: articles.slug,
      views: articles.views,
      isPublished: articles.isPublished,
      createdAt: articles.createdAt,
    })
    .from(articles)
    .orderBy(desc(articles.views))
    .limit(10)

  const helpfulAgg = await db
    .select({
      articleId: kbArticleFeedback.articleId,
      helpful: sql<number>`SUM(CASE WHEN ${kbArticleFeedback.isHelpful} = TRUE THEN 1 ELSE 0 END)`,
      notHelpful: sql<number>`SUM(CASE WHEN ${kbArticleFeedback.isHelpful} = FALSE THEN 1 ELSE 0 END)`,
    })
    .from(kbArticleFeedback)
    .groupBy(kbArticleFeedback.articleId)

  const helpfulByArticle: Record<number, { helpful: number; notHelpful: number; ratio: number }> = {}
  ;(helpfulAgg as any[]).forEach(r => {
    const yes = Number(r.helpful ?? 0)
    const no = Number(r.notHelpful ?? 0)
    const tot = yes + no
    helpfulByArticle[r.articleId as number] = { helpful: yes, notHelpful: no, ratio: tot ? yes / tot : 0 }
  })

  const enrichedTop = (topViewed as any[]).map(a => ({
    ...a,
    feedback: helpfulByArticle[a.id] ?? { helpful: 0, notHelpful: 0, ratio: 0 },
  }))

  return c.json({ kb: { topViewed: enrichedTop } })
})

// --- CSAT (optional: based on ticket_ratings if exists) ---
r.get('/tickets/csat', zValidator('query', dateRangeQuery), async (c) => {
  if (!ticketRatings) return c.json({ csat: null, reason: 'ticket_ratings table not present' })
  const { dateFrom, dateTo } = c.req.valid('query')
  const { from, to } = parseWindow({ dateFrom, dateTo })

  const aggResult = await db
    .select({
      total: sql<number>`COUNT(*)`,
      good: sql<number>`SUM(CASE WHEN ${ticketRatings.rating} >= 4 THEN 1 ELSE 0 END)`,
    })
    .from(ticketRatings)
    .where(between(ticketRatings.createdAt, from, to))

  const agg = aggResult[0]

  const total = Number(agg?.total ?? 0)
  const good = Number(agg?.good ?? 0)
  const csat = total ? good / total : null

  return c.json({ window: { from: from.toISOString(), to: to.toISOString() }, total, good, csat })
})

export default r