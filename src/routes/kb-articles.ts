// backend/src/routes/kb-articles.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import { searchSchema, createArticleSchema, updateArticleSchema } from '../validators/kb.js'
import { db } from '../db/index.js'
import { articles, categories, tags, articleTags, users, articleFeedback } from '../db/schema.js'
import { requireAuth, requireRole, withAuthIfPresent } from '../middleware/auth.js'
import { optionalAuth } from '../middleware/optionalAuth.js'
import { uniqueSlug } from '../lib/slug.js'
import { sanitizeArticleHtml } from '../lib/sanitize.js'
import { getClientIp } from '../lib/ip.js'

// ---- helpers -----------------------------------------------------
async function ensureArticleTagLinks(articleId: number, tagIds?: number[]) {
  if (typeof tagIds === 'undefined') return
  if (Array.isArray(tagIds) && tagIds.length === 0) {
    await db.delete(articleTags).where(eq(articleTags.articleId, articleId))
    return
  }
  await db.delete(articleTags).where(eq(articleTags.articleId, articleId))
  const rows = tagIds.map((tid) => ({ articleId, tagId: tid }))
  await db.insert(articleTags).values(rows).onConflictDoNothing()
}

function isNumericId(idOrSlug: string) {
  return /^\d+$/.test(idOrSlug)
}

// Small helper to sanitize optional excerpt fields uniformly
function safeExcerpt(excerpt: string | null) {
  return excerpt ? sanitizeArticleHtml(excerpt) : null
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

  const whereClauses: any[] = []
  if (!me || me.role === 'user') {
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

  const itemsRaw = await base.orderBy(orderExpr).limit(limit).offset(offset)

  // 🔐 Sanitize excerpt on output
  const items = itemsRaw.map((it: any) => ({
    ...it,
    excerpt: safeExcerpt(it.excerpt),
  }))

  return c.json({ items, page, limit, total: Number(totalRow?.total ?? 0) })
})

// GET /api/kb/articles/search
r.get(
  '/search',
  zValidator('query', searchSchema),
  async (c) => {
    const { query: text, categoryId, tags: tagList, page, limit } = c.req.valid('query')
    const searchTerm = `%${text}%`
    const conditions: any[] = [eq(articles.isPublished, true)]

    if (categoryId) conditions.push(eq(articles.categoryId, categoryId))

    const searchCondition = or(
      ilike(articles.title, searchTerm),
      ilike(articles.excerpt, searchTerm),
      ilike(articles.content, searchTerm),
    )
    if (searchCondition) conditions.push(searchCondition)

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

    const [countRow] = await db
      .select({ total: sql<number>`COUNT(*)` })
      .from(articles)
      .where(conditions.length ? and(...conditions) : undefined)

    const itemsRaw = await base.orderBy(desc(articles.createdAt)).limit(limit).offset(offset)

    // 🔐 Sanitize excerpt on output
    const items = itemsRaw.map((it: any) => ({
      ...it,
      excerpt: safeExcerpt(it.excerpt),
    }))

    return c.json({ items, total: Number(countRow?.total ?? 0), page, limit })
  },
)

// GET /api/kb/articles/popular (before catch-all)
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

  // 🔐 Sanitize excerpt on output
  const items = rows.map(r => ({ ...r, excerpt: safeExcerpt(r.excerpt) }))
  return c.json({ items })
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

  // Increment views (best-effort, non-blocking)
  db.update(articles)
    .set({ views: sql`${articles.views} + 1` })
    .where(eq(articles.id, art.id))
    .execute()
    .catch(() => {})

  // Fetch tags for this article
  const tagRows = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .innerJoin(articleTags, eq(tags.id, articleTags.tagId))
    .where(eq(articleTags.articleId, art.id))

  // --- Feedback tallies ---
  const helpfulResult = await db
    .select({ value: count() })
    .from(articleFeedback)
    .where(and(eq(articleFeedback.articleId, art.id), eq(articleFeedback.helpful, true)))

  const helpfulRaw = helpfulResult[0]?.value ?? 0

  const notHelpfulResult = await db
    .select({ value: count() })
    .from(articleFeedback)
    .where(and(eq(articleFeedback.articleId, art.id), eq(articleFeedback.helpful, false)))

  const notHelpfulRaw = notHelpfulResult[0]?.value ?? 0

  const helpfulCount = Number(helpfulRaw ?? 0)
  const notHelpfulCount = Number(notHelpfulRaw ?? 0)
  const totalVotes = helpfulCount + notHelpfulCount
  const helpfulRatio = totalVotes ? helpfulCount / totalVotes : 0

  // --- Related articles ---
  const RELATED_LIMIT = 5
  const tagIdRows = await db
    .select({ tagId: articleTags.tagId })
    .from(articleTags)
    .where(eq(articleTags.articleId, art.id))
  const tagIdList = tagIdRows.map(t => t.tagId)
  const currentCategoryId = art.category?.id ?? null

  let relatedRows: {
    id: number
    title: string
    slug: string
    categoryId: number | null
    excerpt: string | null
    views: number | null
    createdAt: Date | null
    sharedTagCount: number
    sameCategory: number
  }[] = []

  if (tagIdList.length === 0) {
    relatedRows = await db
      .select({
        id: articles.id,
        title: articles.title,
        slug: articles.slug,
        categoryId: articles.categoryId,
        excerpt: articles.excerpt,
        views: articles.views,
        createdAt: articles.createdAt,
        sharedTagCount: sql<number>`0`.as('shared_tag_count'),
        sameCategory: sql<number>`CASE WHEN ${articles.categoryId} = ${currentCategoryId} THEN 1 ELSE 0 END`.as('same_category'),
      })
      .from(articles)
      .where(and(eq(articles.isPublished, true), sql`${articles.id} <> ${art.id}`))
      .orderBy(
        sql`CASE WHEN ${articles.categoryId} = ${currentCategoryId} THEN 1 ELSE 0 END DESC`,
        desc(articles.views),
        desc(articles.createdAt),
      )
      .limit(RELATED_LIMIT)
  } else {
    relatedRows = await db
      .select({
        id: articles.id,
        title: articles.title,
        slug: articles.slug,
        categoryId: articles.categoryId,
        excerpt: articles.excerpt,
        views: articles.views,
        createdAt: articles.createdAt,
        sharedTagCount: sql<number>`COUNT(DISTINCT ${articleTags.tagId})`.as('shared_tag_count'),
        sameCategory: sql<number>`CASE WHEN ${articles.categoryId} = ${currentCategoryId} THEN 1 ELSE 0 END`.as('same_category'),
      })
      .from(articles)
      .leftJoin(
        articleTags,
        and(
          eq(articleTags.articleId, articles.id),
          inArray(articleTags.tagId, tagIdList),
        ),
      )
      .where(and(eq(articles.isPublished, true), sql`${articles.id} <> ${art.id}`))
      .groupBy(
        articles.id,
        articles.title,
        articles.slug,
        articles.categoryId,
        articles.excerpt,
        articles.views,
        articles.createdAt,
      )
      .orderBy(
        sql`COUNT(DISTINCT ${articleTags.tagId}) DESC`,
        sql`CASE WHEN ${articles.categoryId} = ${currentCategoryId} THEN 1 ELSE 0 END DESC`,
        desc(articles.views),
        desc(articles.createdAt),
      )
      .limit(RELATED_LIMIT)
  }

  // 🔐 Sanitize outgoing content + excerpts everywhere
  const sanitizedContent = sanitizeArticleHtml(art.content ?? '')
  const sanitizedExcerpt = safeExcerpt(art.excerpt)

  const related = relatedRows.map(r => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    categoryId: r.categoryId,
    excerpt: safeExcerpt(r.excerpt),
    views: r.views,
    createdAt: r.createdAt ?? new Date(),
    _score: { sharedTagCount: r.sharedTagCount, sameCategory: r.sameCategory === 1 },
  }))

  return c.json({
    article: {
      ...art,
      content: sanitizedContent,
      excerpt: sanitizedExcerpt,
      tags: tagRows,
      feedback: {
        helpfulCount,
        notHelpfulCount,
        helpfulRatio,
        totalVotes,
      },
      related,
    },
  })
})

// PATCH /api/kb/articles/:id  (author/admin)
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

  const todayStart = sql`date_trunc('day', now())`
  const todayEnd   = sql`date_trunc('day', now()) + interval '1 day'`

  const identityPredicate =
    me?.id
      ? eq(articleFeedback.userId, me.id)
      : (ip ? and(isNull(articleFeedback.userId), eq(articleFeedback.ip, ip)) : sql`false`)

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
      return c.json({ ok: false, message: 'You already voted today.' }, 200)
    }
    if (code === '42703' && 'ip' in values) {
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

/** GET /api/kb/articles/:id/feedback/status */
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