// backend/src/routes/kb-articles.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, asc, desc, eq, ilike, inArray, or, sql, isNull } from 'drizzle-orm'
import { searchSchema } from '../validators/kb.js'
import { db } from '../db/index.js'
import { articles, categories, tags, articleTags, users, articleFeedback } from '../db/schema.js'
import { createArticleSchema, updateArticleSchema } from '../validators/kb.js'
import { requireAuth, requireRole, withAuthIfPresent } from '../middleware/auth.js'
import { uniqueSlug } from '../lib/slug.js'
import { optionalAuth } from '../middleware/optionalAuth.js'
import { sanitizeArticleHtml } from '../lib/sanitize.js'
import { getClientIp } from '../lib/ip.js'

// ---- helpers -----------------------------------------------------

async function ensureArticleTagLinks(articleId: number, tagIds?: number[]) {
  // Undefined -> do nothing (keep as-is)
  if (typeof tagIds === 'undefined') return

  // Empty array -> clear all links
  if (Array.isArray(tagIds) && tagIds.length === 0) {
    await db.delete(articleTags).where(eq(articleTags.articleId, articleId))
    return
  }

  // Replace with provided tags
  await db.delete(articleTags).where(eq(articleTags.articleId, articleId))
  const rows = tagIds.map((tid) => ({ articleId, tagId: tid }))
  await db.insert(articleTags).values(rows).onConflictDoNothing()
}

function isNumericId(idOrSlug: string) {
  return /^\d+$/.test(idOrSlug)
}

// ---- router ------------------------------------------------------

const r = new Hono()

// POST /api/kb/articles  (agent/admin)
r.post(
  '/',
  requireAuth,
  requireRole('agent'),
  zValidator('json', createArticleSchema),
  async (c) => {
    const me = c.get('user') as { id: number; role: 'admin'|'agent'|'user' }
    const body = c.req.valid('json')

    const slug = await uniqueSlug(body.title, async (s) => {
      const exists = await db.select({ id: articles.id }).from(articles).where(eq(articles.slug, s))
      return exists.length > 0
    })

    const clean = sanitizeArticleHtml(body.content)
    const [created] = await db.insert(articles).values({
      title: body.title,
      slug,
      content: clean,
      excerpt: body.excerpt ?? null,
      categoryId: body.categoryId ?? null,
      authorId: me.id,
      isPublished: false,
    }).returning()

    if (!created) {
      return c.json({ error: 'Failed to create article' }, 500)
    }

    await ensureArticleTagLinks(created.id, body.tagIds)

    return c.json({ article: created }, 201)
  },
)

// GET /api/kb/articles (list) — PUBLIC (published) + staff (drafts)
r.get('/', withAuthIfPresent, async (c) => {
  const me = c.get('user') as { id?: number; role?: 'admin'|'agent'|'user' } | undefined

  const url = new URL(c.req.url)
  const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'))
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? '20')))
  const offset = (page - 1) * limit

  const categoryId = url.searchParams.get('categoryId')
  const tagsCsv = url.searchParams.get('tags')
  const tagIds = tagsCsv ? tagsCsv.split(',').map((s) => Number(s)).filter(Boolean) : []
  const search = url.searchParams.get('search')?.trim() || ''

  const sortBy = (url.searchParams.get('sortBy') ?? 'createdAt') as 'createdAt'|'updatedAt'|'views'
  const order = (url.searchParams.get('order') ?? 'desc') as 'asc'|'desc'

  const whereClauses = []
  if (!me || me.role === 'user') {
    // public users only see published
    whereClauses.push(eq(articles.isPublished, true))
  }
  if (categoryId) {
    whereClauses.push(eq(articles.categoryId, Number(categoryId)))
  }
  if (search) {
    const q = `%${search}%`
    whereClauses.push(or(ilike(articles.title, q), ilike(articles.excerpt, q), ilike(articles.content, q)))
  }

  let base: any = db
    .select({
      id: articles.id,
      title: articles.title,
      slug: articles.slug,
      excerpt: articles.excerpt,
      isPublished: articles.isPublished,
      views: articles.views,
      createdAt: articles.createdAt,
      updatedAt: articles.updatedAt,
      category: { id: categories.id, name: categories.name, slug: categories.slug },
      author: { id: users.id, name: users.name, email: users.email },
    })
    .from(articles)
    .leftJoin(categories, eq(articles.categoryId, categories.id))
    .innerJoin(users, eq(articles.authorId, users.id))

  if (whereClauses.length) base = base.where(and(...whereClauses))

  // Tag filter (AND semantics)
  if (tagIds.length) {
    const tagMap = await db
      .select({ articleId: articleTags.articleId, tagId: articleTags.tagId })
      .from(articleTags)
      .where(inArray(articleTags.tagId, tagIds))

    const counts = new Map<number, number>()
    tagMap.forEach(({ articleId }) => counts.set(articleId, (counts.get(articleId) ?? 0) + 1))
    const matchedIds = [...counts.entries()].filter(([_, cnt]) => cnt === tagIds.length).map(([id]) => id)

    if (matchedIds.length === 0) {
      return c.json({ items: [], page, limit, total: 0 })
    }
    base = base.where(inArray(articles.id, matchedIds))
  }

  const orderExpr = order === 'asc' ? asc(articles[sortBy]) : desc(articles[sortBy])

  let countQuery: any = db
    .select({ total: sql<number>`COUNT(*)` })
    .from(articles)

  if (whereClauses.length) {
    countQuery = countQuery.where(and(...whereClauses))
  }

  const [totalRow] = await countQuery

  const items = await base.orderBy(orderExpr).limit(limit).offset(offset)
  return c.json({ items, page, limit, total: Number(totalRow?.total ?? 0) })
})

r.get(
  '/search',
  zValidator('query', searchSchema),
  async (c) => {
    const { query: text, categoryId, tags: tagList, page, limit } = c.req.valid('query')
    const searchTerm = `%${text}%`
    const conditions = [eq(articles.isPublished, true)]
    if (categoryId) conditions.push(eq(articles.categoryId, categoryId))

    const searchCondition = or(
      ilike(articles.title, searchTerm),
      ilike(articles.excerpt, searchTerm),
      ilike(articles.content, searchTerm),
    )
    if (searchCondition) {
      conditions.push(searchCondition)
    }

    const offset = (page - 1) * limit

    let base: any = db
      .select({
        id: articles.id,
        title: articles.title,
        slug: articles.slug,
        excerpt: articles.excerpt,
        views: articles.views,
        createdAt: articles.createdAt,
        category: { id: categories.id, name: categories.name },
        author: { id: users.id, name: users.name },
      })
      .from(articles)
      .leftJoin(categories, eq(articles.categoryId, categories.id))
      .innerJoin(users, eq(articles.authorId, users.id))
      .where(and(...conditions))

    if (tagList && tagList.length > 0) {
      const tIds = tagList.map(Number).filter(Boolean)
      if (tIds.length) {
        const links = await db
          .select({ articleId: articleTags.articleId })
          .from(articleTags)
          .where(inArray(articleTags.tagId, tIds))
        const ids = [...new Set(links.map(l => l.articleId))]
        if (!ids.length) return c.json({ items: [], total: 0, page, limit }, 200)
        base = base.where(inArray(articles.id, ids))
      }
    }

    const [countRow] = await db.select({ total: sql<number>`COUNT(*)` }).from(articles).where(conditions.length ? and(...conditions) : undefined)
    const items = await base.orderBy(desc(articles.createdAt)).limit(limit).offset(offset)
    return c.json({ items, total: Number(countRow?.total ?? 0), page, limit })
  },
)

// Popular before catch-all
r.get('/popular', async (c) => {
  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      slug: articles.slug,
      excerpt: articles.excerpt,
      views: articles.views,
      createdAt: articles.createdAt,
      category: { id: categories.id, name: categories.name },
    })
    .from(articles)
    .leftJoin(categories, eq(articles.categoryId, categories.id))
    .where(eq(articles.isPublished, true))
    .orderBy(desc(articles.views))
    .limit(10)

  return c.json({ items: rows })
})

// GET /api/kb/articles/:idOrSlug (public: published; staff: include drafts)
r.get('/:idOrSlug', optionalAuth, async (c) => {
  const idOrSlug = c.req.param('idOrSlug')
  const me = (c as any).get('user') as any

  const where = isNumericId(idOrSlug)
    ? eq(articles.id, Number(idOrSlug))
    : eq(articles.slug, idOrSlug)

  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      slug: articles.slug,
      content: articles.content,
      excerpt: articles.excerpt,
      isPublished: articles.isPublished,
      views: articles.views,
      createdAt: articles.createdAt,
      updatedAt: articles.updatedAt,
      category: { id: categories.id, name: categories.name, slug: categories.slug },
      author: { id: users.id, name: users.name, email: users.email },
    })
    .from(articles)
    .leftJoin(categories, eq(articles.categoryId, categories.id))
    .innerJoin(users, eq(articles.authorId, users.id))
    .where(where)
    .limit(1)

  const art = rows[0]
  if (!art) return c.json({ error: 'Not found' }, 404)

  const isPrivileged = me && (me.role === 'agent' || me.role === 'admin')
  if (!isPrivileged && !art.isPublished) {
    return c.json({ error: 'Not found' }, 404)
  }

  // Increment views (best-effort)
  db.update(articles)
    .set({ views: sql`${articles.views} + 1` })
    .where(eq(articles.id, art.id))
    .execute()
    .catch(() => {})

  const tagRows = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .innerJoin(articleTags, eq(tags.id, articleTags.tagId))
    .where(eq(articleTags.articleId, art.id))

  return c.json({ article: { ...art, tags: tagRows } })
})

// PATCH /api/kb/articles/:id   (author/admin)
r.patch(
  '/:id',
  requireAuth,
  zValidator('json', updateArticleSchema),
  async (c) => {
    const me = c.get('user') as { id: number; role: 'admin'|'agent'|'user' }
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)

    const [existing] = await db.select().from(articles).where(eq(articles.id, id))
    if (!existing) return c.json({ error: 'Not found' }, 404)

    const isOwner = existing.authorId === me.id
    const canEdit = isOwner || me.role === 'admin'
    if (!canEdit) return c.json({ error: 'Forbidden' }, 403)

    const body = c.req.valid('json')

    let newSlug = existing.slug
    if (body.title && body.title !== existing.title) {
      newSlug = await uniqueSlug(body.title, async (s) => {
        const x = await db.select({ id: articles.id }).from(articles).where(eq(articles.slug, s))
        return x.length > 0 && x[0]?.id !== id
      })
    }

    const newContent = body.content ? sanitizeArticleHtml(body.content) : existing.content
    const [updated] = await db
      .update(articles)
      .set({
        title: body.title ?? existing.title,
        slug: newSlug,
        content: newContent,
        excerpt: body.excerpt ?? existing.excerpt,
        categoryId: body.categoryId ?? existing.categoryId,
        updatedAt: new Date(),
      })
      .where(eq(articles.id, id))
      .returning()

    if (!updated) {
      return c.json({ error: 'Failed to update article' }, 500)
    }

    await ensureArticleTagLinks(id, body.tagIds)

    return c.json({ article: updated })
  },
)

// PATCH /api/kb/articles/:id/publish  (agent/admin)
r.patch('/:id/publish', requireAuth, requireRole('agent'), async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)

  const [existing] = await db.select().from(articles).where(eq(articles.id, id))
  if (!existing) return c.json({ error: 'Not found' }, 404)

  const [updated] = await db
    .update(articles)
    .set({ isPublished: !existing.isPublished, updatedAt: new Date() })
    .where(eq(articles.id, id))
    .returning()

  return c.json({ article: updated })
})

// DELETE /api/kb/articles/:id  (author/admin)
r.delete('/:id', requireAuth, async (c) => {
  const me = c.get('user') as { id: number; role: 'admin'|'agent'|'user' }
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id)) return c.json({ error: 'Invalid id' }, 400)

  const [existing] = await db.select().from(articles).where(eq(articles.id, id))
  if (!existing) return c.json({ error: 'Not found' }, 404)

  const isOwner = existing.authorId === me.id
  const canDelete = isOwner || me.role === 'admin'
  if (!canDelete) return c.json({ error: 'Forbidden' }, 403)

  await db.delete(articleTags).where(eq(articleTags.articleId, id))
  await db.delete(articles).where(eq(articles.id, id))

  return c.json({ success: true })
})

// POST /api/kb/articles/:id/feedback?helpful=true|false
r.post('/:id/feedback', withAuthIfPresent, async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return c.json({ error: 'Invalid id' }, 400)

  const helpfulParam = new URL(c.req.url).searchParams.get('helpful')
  const helpful = (helpfulParam ?? 'true') === 'true'

  const me = c.get('user') as { id?: number } | undefined
  const ip = getClientIp(c) ?? null

  // Today window (UTC)
  const todayStart = sql`date_trunc('day', now())`
  const todayEnd   = sql`date_trunc('day', now()) + interval '1 day'`

  // Correct identity predicate:
  // - if logged-in:   match same userId
  // - if anonymous:   user_id IS NULL AND ip = <ip>
  // - if no ip:       predicate = false (won't match anything)
  const identityPredicate =
    me?.id
      ? eq(articleFeedback.userId, me.id)
      : (ip ? and(isNull(articleFeedback.userId), eq(articleFeedback.ip, ip)) : sql`false`)

  // Best-effort pre-check (still raceable)
  const existing = await db
    .select({ id: articleFeedback.id })
    .from(articleFeedback)
    .where(and(
      eq(articleFeedback.articleId, id),
      sql`${articleFeedback.createdAt} >= ${todayStart} AND ${articleFeedback.createdAt} < ${todayEnd}`,
      identityPredicate
    ))
    .limit(1)

  if (existing.length > 0) {
    return c.json({ ok: false, message: 'You already voted today.' }, 200)
  }

  // Prepare values (conditionally include ip)
  const values: any = {
    articleId: id,
    userId: me?.id ?? null,
    helpful,
  }
  if (ip) values.ip = ip

  try {
    await db.insert(articleFeedback).values(values)
  } catch (e: any) {
    const code = e?.code || e?.sourceError?.code || e?.cause?.code
    if (code === '23505') {
      // Partial unique index collided (race) -> treat as already-voted
      return c.json({ ok: false, message: 'You already voted today.' }, 200)
    }
    if (code === '42703' && 'ip' in values) {
      // Column "ip" missing in DB, retry without ip
      try {
        await db.insert(articleFeedback).values({
          articleId: id,
          userId: me?.id ?? null,
          helpful,
        })
      } catch (e2: any) {
        const code2 = e2?.code || e2?.sourceError?.code || e2?.cause?.code
        if (code2 === '23505') {
          return c.json({ ok: false, message: 'You already voted today.' }, 200)
        }
        console.error('feedback insert retry failed', e2)
        return c.json({ ok: false, message: 'Failed to record feedback.' }, 500)
      }
    } else {
      console.error('feedback insert failed', e)
      return c.json({ ok: false, message: 'Failed to record feedback.' }, 500)
    }
  }

  // Aggregate counts
  const [agg] = await db
    .select({
      yes: sql<number>`SUM(CASE WHEN ${articleFeedback.helpful} = TRUE THEN 1 ELSE 0 END)`,
      no:  sql<number>`SUM(CASE WHEN ${articleFeedback.helpful} = FALSE THEN 1 ELSE 0 END)`,
    })
    .from(articleFeedback)
    .where(eq(articleFeedback.articleId, id))

  return c.json({
    ok: true,
    message: 'Feedback recorded successfully.',
    stats: {
      helpful: Number(agg?.yes ?? 0),
      notHelpful: Number(agg?.no ?? 0),
    },
  })
})

/** GET /api/kb/articles/:id/feedback/status
 *  Returns if the current user/IP has voted today, and the next reset time.
 */
r.get('/:id/feedback/status', withAuthIfPresent, async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return c.json({ error: 'Invalid id' }, 400)

  const me = c.get('user') as { id?: number } | undefined
  const ip = getClientIp(c) ?? null

  const todayStart = sql`date_trunc('day', now())`
  const todayEnd   = sql`date_trunc('day', now()) + interval '1 day'`

  const identityPredicate =
    me?.id
      ? eq(articleFeedback.userId, me.id)
      : (ip ? and(isNull(articleFeedback.userId), eq(articleFeedback.ip, ip)) : sql`false`)

  const [row] = await db
    .select({ helpful: articleFeedback.helpful })
    .from(articleFeedback)
    .where(and(
      eq(articleFeedback.articleId, id),
      sql`${articleFeedback.createdAt} >= ${todayStart} AND ${articleFeedback.createdAt} < ${todayEnd}`,
      identityPredicate
    ))
    .limit(1)

  // Next UTC midnight
  const now = new Date()
  const resetAt = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1, 0, 0, 0, 0,
  )).toISOString()

  return c.json({
    votedToday: !!row,
    value: row ? (row.helpful ? 'yes' : 'no') : null,
    resetAt,
  })
})

export default r