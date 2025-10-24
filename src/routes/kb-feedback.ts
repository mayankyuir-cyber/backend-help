import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { kbFeedbackInput, kbRelatedQuery } from '../validators/kb-feedback.js'
import { db } from '../db/index.js'
import { kbArticleFeedback } from '../db/schema.kbFeedback.js'
import { and, count, eq, sql } from 'drizzle-orm'
import { ipToHash } from '../lib/ipHash.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { withAuthIfPresent } from '../middleware/auth.js'

export const kbFeedback = new Hono()

// POST /api/kb/feedback  (rate-limited)
kbFeedback.post(
  '/feedback',
  rateLimit({ windowMs: 60_000, max: 10 }), // IP-level bucket (key removed)
  withAuthIfPresent,
  zValidator('json', kbFeedbackInput),
  async (c) => {
    const body = c.req.valid('json')
    const user = c.get('user') as { id: number } | undefined
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || c.req.raw.headers.get('x-forwarded-for') || (c.req.raw as any).ip || ''
    const ipHash = ipToHash(typeof ip === 'string' ? ip : String(ip))

    try {
      // insert feedback (unique by (article,user) OR (article,ipHash))
      await db.insert(kbArticleFeedback).values({
        articleId: body.articleId,
        userId: user?.id ?? null,
        isHelpful: body.isHelpful,
        note: body.note,
        ipHash: user ? null : ipHash, // prefer user constraint when logged in
      })
    } catch (err: any) {
      // Unique violation => already submitted
      if ((err?.message || '').includes('uniq_kb_feedback_article_user') || (err?.message || '').includes('uniq_kb_feedback_article_ip')) {
        return c.json({ message: 'Already submitted' }, 409)
      }
      throw err
    }

    // compute fresh tallies
    const helpfulResult = await db
      .select({ value: count() })
      .from(kbArticleFeedback)
      .where(and(eq(kbArticleFeedback.articleId, body.articleId), eq(kbArticleFeedback.isHelpful, true)))
    
    const helpfulCount = helpfulResult[0]?.value ?? 0

    const notHelpfulResult = await db
      .select({ value: count() })
      .from(kbArticleFeedback)
      .where(and(eq(kbArticleFeedback.articleId, body.articleId), eq(kbArticleFeedback.isHelpful, false)))
    
    const notHelpfulCount = notHelpfulResult[0]?.value ?? 0

    const total = helpfulCount + notHelpfulCount
    const helpfulRatio = total ? helpfulCount / total : 0

    return c.json({
      helpfulCount,
      notHelpfulCount,
      helpfulRatio,
    })
  }
)

// GET /api/kb/articles/:id/related
kbFeedback.get(
  '/articles/:id{[0-9]+}/related',
  zValidator('query', kbRelatedQuery),
  async (c) => {
    const id = Number(c.req.param('id'))
    const { limit } = c.req.valid('query')

    // Scoring: shared tags desc, same category, views desc, created desc
    const rows = await db.execute<{
      id: number
      title: string
      slug: string
      category_id: number | null
      excerpt: string | null
      views: number | null
      shared_tag_count: number
      same_category: number
      created_at: string
    }>(sql`
      WITH base AS (
        SELECT a2.id, a2.title, a2.slug, a2.category_id, a2.excerpt, a2.views, a2.created_at
        FROM kb_articles a2
        WHERE a2.is_published = true AND a2.id <> ${id}
      ),
      shared AS (
        SELECT b.id,
               COUNT(at2.tag_id)::int AS shared_tag_count
        FROM base b
        JOIN kb_article_tags at2 ON at2.article_id = b.id
        WHERE at2.tag_id IN (
          SELECT tag_id FROM kb_article_tags WHERE article_id = ${id}
        )
        GROUP BY b.id
      ),
      cat AS (
        SELECT b.id,
               CASE WHEN b.category_id = (SELECT category_id FROM kb_articles WHERE id=${id}) THEN 1 ELSE 0 END AS same_category
        FROM base b
      )
      SELECT b.id, b.title, b.slug, b.category_id, b.excerpt, b.views, b.created_at,
             COALESCE(s.shared_tag_count,0) as shared_tag_count,
             c.same_category
      FROM base b
      LEFT JOIN shared s ON s.id = b.id
      LEFT JOIN cat c ON c.id = b.id
      ORDER BY s.shared_tag_count DESC, c.same_category DESC, b.views DESC NULLS LAST, b.created_at DESC
      LIMIT ${limit}
    `)

    return c.json(rows.rows)
  }
)