import {
  pgTable,
  serial,
  integer,
  text,
  varchar,
  timestamp,
  boolean,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { users } from "./schema.js"; // base schema with users/sessions

export const categories = pgTable(
  "categories",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    icon: text("icon"),
    order: integer("ord").default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    slugIdx: uniqueIndex("categories_slug_unique").on(t.slug),
    nameIdx: uniqueIndex("categories_name_unique").on(t.name),
  })
);

export const tags = pgTable(
  "tags",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
  },
  (t) => ({
    nameUnique: uniqueIndex("tags_name_unique").on(t.name),
  })
);

export const articles = pgTable(
  "knowledge_base_articles",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    content: text("content").notNull(),
    excerpt: text("excerpt"),
    categoryId: integer("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    authorId: integer("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPublished: boolean("is_published").notNull().default(false),
    views: integer("views").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    slugUnique: uniqueIndex("kb_articles_slug_unique").on(t.slug),
    catIdx: index("kb_articles_category_idx").on(t.categoryId),
    pubIdx: index("kb_articles_published_idx").on(t.isPublished),
    createdIdx: index("kb_articles_created_idx").on(t.createdAt),
  })
);

export const articleTags = pgTable(
  "article_tags",
  {
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => ({
    pk: uniqueIndex("article_tags_pk").on(t.articleId, t.tagId),
  })
);

// ---------------- Relations (optional but useful) ----------------
export const categoriesRelations = relations(categories, ({ many }) => ({
  articles: many(articles),
}));

export const tagsRelations = relations(tags, ({ many }) => ({
  articles: many(articleTags),
}));

export const articlesRelations = relations(articles, ({ one, many }) => ({
  category: one(categories, {
    fields: [articles.categoryId],
    references: [categories.id],
  }),
  author: one(users, { fields: [articles.authorId], references: [users.id] }),
  tags: many(articleTags),
}));

export const articleTagsRelations = relations(articleTags, ({ one }) => ({
  article: one(articles, {
    fields: [articleTags.articleId],
    references: [articles.id],
  }),
  tag: one(tags, { fields: [articleTags.tagId], references: [tags.id] }),
}));

export const articleFeedback = pgTable('article_feedback', {
  id: serial('id').primaryKey(),
  articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  userId: integer('user_id'),
  helpful: boolean('helpful').notNull(),
  ip: varchar('ip', { length: 64 }), // ← this must exist in your schema
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
  byArticleIdx: index('article_feedback_article_idx').on(t.articleId),
  byUserIdx: index('article_feedback_user_idx').on(t.userId),
  byHelpfulIdx: index('article_feedback_helpful_idx').on(t.helpful),
  byIpIdx: index('article_feedback_ip_idx').on(t.ip),
  byArticleCreatedIdx: index('article_feedback_article_created_idx').on(t.articleId, t.createdAt),
}))
