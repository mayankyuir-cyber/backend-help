// backend/src/db/schema.kbFeedback.ts
import { pgTable, serial, integer, boolean, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
import { articles } from './schema.kb.js'
import { users } from './schema.js'

export const kbArticleFeedback = pgTable(
  'kb_article_feedback',
  {
    id: serial('id').primaryKey(),
    articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    isHelpful: boolean('is_helpful').notNull(),
    note: text('note'),
    ipHash: text('ip_hash'), // SHA256(ip+salt), no raw IP
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    // one feedback per user per article (when logged in)
    uniqUserArticle: uniqueIndex('uniq_kb_feedback_article_user').on(t.articleId, t.userId),
    // one feedback per ipHash per article (for anonymous)
    uniqIpArticle: uniqueIndex('uniq_kb_feedback_article_ip').on(t.articleId, t.ipHash),
    idxArticle: index('idx_kb_feedback_article_id').on(t.articleId),
    idxArticleHelpful: index('idx_kb_feedback_article_helpful').on(t.articleId, t.isHelpful),
  })
)

export const kbArticleFeedbackRelations = relations(kbArticleFeedback, ({ one }) => ({
  article: one(articles, { fields: [kbArticleFeedback.articleId], references: [articles.id] }),
  user: one(users, { fields: [kbArticleFeedback.userId], references: [users.id] }),
}))
