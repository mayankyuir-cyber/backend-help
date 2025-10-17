import { z } from 'zod'
import { idSchema, paginationSchema, sortSchema } from './common.js'

// ==========================
// 📚 CATEGORY VALIDATION
// ==========================
export const createCategorySchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  description: z.string().optional().nullable(),
  icon: z.string().optional().nullable(),
  order: z.number().int().nonnegative().optional().default(0),
})

export const updateCategorySchema = createCategorySchema.partial()
export const categoryIdSchema = z.object({
  id: z.coerce.number().int().positive(),
})
export type CreateCategoryInput = z.infer<typeof createCategorySchema>
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>
// ==========================
// 🏷️ TAG VALIDATION
// ==========================
export const tagSchema = z.object({
  name: z.string().min(1, 'Tag name required').max(50),
})

export type TagInput = z.infer<typeof tagSchema>
// ==========================
// 📰 ARTICLE VALIDATION
// ==========================
export const createArticleSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(200),
  content: z.string().min(20, 'Content too short'),
  excerpt: z.string().max(280, 'Excerpt too long').optional(),
  categoryId: idSchema.optional().nullable(),
  tagIds: z.array(idSchema).optional(),
})

export const updateArticleSchema = createArticleSchema.partial()

export const articlePublishSchema = z.object({
  id: idSchema,
  isPublished: z.boolean(),
})

export type CreateArticleInput = z.infer<typeof createArticleSchema>
export type UpdateArticleInput = z.infer<typeof updateArticleSchema>
export type ArticlePublishInput = z.infer<typeof articlePublishSchema>
// ==========================
// 🔍 SEARCH / FILTER VALIDATION
// ==========================
export const searchSchema = z.object({
  query: z.string().trim().min(1, 'Search query required').max(100),
  categoryId: idSchema.optional(),
  tags: z.array(z.string()).optional(),
  page: paginationSchema.shape.page,
  limit: paginationSchema.shape.limit,
})

export const filterSchema = paginationSchema
  .extend({
    categoryId: idSchema.optional(),
    isPublished: z.boolean().optional(),
    sortBy: sortSchema.shape.sortBy,
    order: sortSchema.shape.order,
  })
  .partial()

export type SearchInput = z.infer<typeof searchSchema>
export type FilterInput = z.infer<typeof filterSchema>
