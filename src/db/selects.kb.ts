import { db } from './index.js'
import { articles, categories, tags, articleTags } from './schema.kb.js'
import { users } from './schema.js'
import { and, desc, eq, isNull } from 'drizzle-orm'

export async function getArticleBySlug(slug: string) {
  const rows = await db.select({
    id: articles.id,
    title: articles.title,
    slug: articles.slug,
    content: articles.content,
    excerpt: articles.excerpt,
    isPublished: articles.isPublished,
    views: articles.views,
    createdAt: articles.createdAt,
    updatedAt: articles.updatedAt,
    category: categories,
    author: { id: users.id, name: users.name, email: users.email },
  })
  .from(articles)
  .leftJoin(categories, eq(articles.categoryId, categories.id))
  .innerJoin(users, eq(articles.authorId, users.id))
  .where(eq(articles.slug, slug))
  .limit(1)
  return rows[0] ?? null
}

export async function listArticlesPublic(opts: { page?: number; limit?: number; categoryId?: number | null }) {
  const page = Math.max(1, opts.page ?? 1)
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20))
  const offset = (page - 1) * limit

  const where = and(eq(articles.isPublished, true), opts.categoryId ? eq(articles.categoryId, opts.categoryId) : undefined)

  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      slug: articles.slug,
      excerpt: articles.excerpt,
      createdAt: articles.createdAt,
      views: articles.views,
      category: { id: categories.id, name: categories.name, slug: categories.slug },
      author: { id: users.id, name: users.name },
    })
    .from(articles)
    .leftJoin(categories, eq(articles.categoryId, categories.id))
    .innerJoin(users, eq(articles.authorId, users.id))
    .where(where)
    .orderBy(desc(articles.createdAt))
    .limit(limit)
    .offset(offset)

  return rows
}
