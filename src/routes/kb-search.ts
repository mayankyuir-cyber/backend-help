import { Hono } from 'hono'
import { db } from '../db/index.js'
import { articles, categories, tags, articleTags, users } from '../db/schema.js'
import { and, asc, count, desc, eq, ilike, inArray, or } from 'drizzle-orm'
import { searchSchema, filterSchema } from '../validators/kb.js'
import { zValidator } from '@hono/zod-validator'

export const kbSearch = new Hono()

// =============================
// 🔍 Search KB Articles
// =============================
kbSearch.get(
  '/articles/search',
  zValidator('query', searchSchema),
  async (c) => {
    const query = c.req.valid('query')
    const { query: text, categoryId, tags: tagList, page, limit } = query

    const searchTerm = `%${text}%`
    // Base condition: only published articles
    const conditions = [eq(articles.isPublished, true)]

    // Optional category filter
    if (categoryId) {
      conditions.push(eq(articles.categoryId, categoryId))
    }

    // Search in title, excerpt, and content
    const searchCondition = or(
      ilike(articles.title, searchTerm),
      ilike(articles.excerpt, searchTerm),
      ilike(articles.content, searchTerm)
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

    // Optional tag filtering
    if (tagList && tagList.length > 0) {
      const tagIds = tagList.map((t) => Number(t))
      const tagLinks = await db
        .select({ articleId: articleTags.articleId })
        .from(articleTags)
        .where(inArray(articleTags.tagId, tagIds))
      const articleIds = [...new Set(tagLinks.map((t) => t.articleId))]
      if (articleIds.length > 0) {
        base = base.where(inArray(articles.id, articleIds))
      } else {
        return c.json({ items: [], total: 0 })
      }
    }

    // Count results
    const [countResult] = await db
      .select({ total: count() })
      .from(articles)
      .where(and(...conditions))
    const total = Number(countResult?.total ?? 0)

    const results = await base.orderBy(desc(articles.createdAt)).limit(limit).offset(offset)
    if (!results || results.length === 0) {
  return c.json({ items: [], total: 0, page, limit }, 200)
}
    return c.json({ items: results, total, page, limit })
    console.log('🔍 Searching:', searchTerm, 'results', results.length)

  },
)
// =============================
// 🧩 Filter KB Articles
// =============================
kbSearch.get(
  '/articles/filter',
  zValidator('query', filterSchema),
  async (c) => {
    const query = c.req.valid('query')
    const { categoryId, isPublished, sortBy, order, page, limit } = query
    const offset = ((page ?? 1) - 1) * (limit ?? 20)

    const where = []
    if (typeof isPublished === 'boolean') {
      where.push(eq(articles.isPublished, isPublished))
    }
    if (categoryId) {
      where.push(eq(articles.categoryId, categoryId))
    }

    const orderByField = order === 'asc' ? asc(articles[sortBy ?? 'createdAt']) : desc(articles[sortBy ?? 'createdAt'])

    const [countRow] = await db
      .select({ total: count() })
      .from(articles)
      .where(where.length ? and(...where) : undefined)

    const rows = await db
      .select({
        id: articles.id,
        title: articles.title,
        slug: articles.slug,
        excerpt: articles.excerpt,
        isPublished: articles.isPublished,
        views: articles.views,
        createdAt: articles.createdAt,
        category: { id: categories.id, name: categories.name },
      })
      .from(articles)
      .leftJoin(categories, eq(articles.categoryId, categories.id))
      .where(where.length ? and(...where) : undefined)
      .orderBy(orderByField)
      .limit(limit ?? 20)
      .offset(offset)

    return c.json({ items: rows, total: Number(countRow?.total ?? 0), page: page ?? 1, limit: limit ?? 20 })
  },
)
// =============================
// 🔥 Popular KB Articles
// =============================
kbSearch.get('/articles/popular', async (c) => {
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

// backend/src/routes/kb-search.ts (append)
kbSearch.get('/articles/:id/related', async (c) => {
  const id = Number(c.req.param('id'))
  // get tag ids for article
  const tagRows = await db.select({ tagId: articleTags.tagId }).from(articleTags).where(eq(articleTags.articleId, id))
  const tagIds = tagRows.map(t => t.tagId)
  let rows
  if (tagIds.length) {
    rows = await db
      .select({
        id: articles.id, title: articles.title, slug: articles.slug, excerpt: articles.excerpt,
        views: articles.views, createdAt: articles.createdAt,
        category: { id: categories.id, name: categories.name },
      })
      .from(articles)
      .leftJoin(categories, eq(articles.categoryId, categories.id))
      .where(and(eq(articles.isPublished, true), inArray(articles.id,
        db.select({ id: articleTags.articleId }).from(articleTags).where(inArray(articleTags.tagId, tagIds))
      )))
      .limit(5)
  } else {
    // fallback by category
    const [a] = await db.select().from(articles).where(eq(articles.id, id))
    rows = await db.select({
      id: articles.id, title: articles.title, slug: articles.slug, excerpt: articles.excerpt,
      views: articles.views, createdAt: articles.createdAt,
      category: { id: categories.id, name: categories.name },
    }).from(articles).leftJoin(categories, eq(articles.categoryId, categories.id))
     .where(and(eq(articles.isPublished, true), eq(articles.categoryId, a?.categoryId ?? -1)))
     .limit(5)
  }
  const filtered = rows.filter(r => r.id !== id)
  return c.json({ items: filtered.slice(0, 5) })
})