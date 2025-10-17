import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { eq, desc, count } from 'drizzle-orm'

import { db } from '../db/index.js'
import { categories, articles } from '../db/schema.js'
import {
  createCategorySchema,
  updateCategorySchema,
  categoryIdSchema,
} from '../validators/kb.js'
import {
  requireAuth,
  requireRole,
  withAuthIfPresent,
} from '../middleware/auth.js'
import { toSlug, uniqueSlug } from '../lib/slug.js'
import type { AppBindings } from '../types/hono.js'
import { asc } from 'drizzle-orm'

/**
 * KB Categories API
 * - Public listing and viewing
 * - Admin-only create/update/delete
 * - Uses Drizzle ORM with Neon backend
 */
export const kbCategories = new Hono<AppBindings>()

// ✅ Create category (Admin only)
kbCategories.post(
  '/',
  requireAuth,
  requireRole('admin'),
  zValidator('json', createCategorySchema),
  async (c) => {
    try {
      const body = c.req.valid('json')

      // Generate a unique slug from name
      const slug = await uniqueSlug(body.name, async (candidate) => {
        const existing = await db
          .select({ id: categories.id })
          .from(categories)
          .where(eq(categories.slug, candidate))
        return existing.length > 0
      })

      const [created] = await db
        .insert(categories)
        .values({
          name: body.name,
          description: body.description ?? null,
          icon: body.icon ?? null,
          order: body.order ?? 0,
          slug,
        })
        .returning()

      return c.json({ category: created }, 201)
    } catch (err) {
      console.error('❌ Create category error:', err)
      return c.json({ error: 'Failed to create category' }, 500)
    }
  },
)

// ✅ List categories (Public, optional auth)
kbCategories.get('/', withAuthIfPresent, async (c) => {
  try {
    const rows = await db
      .select()
      .from(categories)
      .orderBy(asc(categories.order), asc(categories.name)) // ✅ ASC, then name as tiebreaker

    return c.json({ categories: rows })
  } catch (err) {
    console.error('❌ List categories error:', err)
    return c.json({ error: 'Failed to fetch categories' }, 500)
  }
})

// ✅ Get single category by ID (Public, optional auth)
kbCategories.get(
  '/:id',
  withAuthIfPresent,
  zValidator('param', categoryIdSchema),
  async (c) => {
    const { id } = c.req.valid('param')
    try {
      const [cat] = await db
        .select()
        .from(categories)
        .where(eq(categories.id, id))

      if (!cat) return c.json({ error: 'Category not found' }, 404)

      const countResult = await db
        .select({ total: count() })
        .from(articles)
        .where(eq(articles.categoryId, id))

      const total = (countResult[0] as any)?.total ?? 0

      return c.json({
        category: { ...cat, articleCount: Number(total) },
      })
    } catch (err) {
      console.error('❌ Fetch category error:', err)
      return c.json({ error: 'Failed to fetch category' }, 500)
    }
  },
)

// ✅ Update category (Admin only)
kbCategories.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  zValidator('param', categoryIdSchema),
  zValidator('json', updateCategorySchema),
  async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')

    try {
      const [existing] = await db
        .select()
        .from(categories)
        .where(eq(categories.id, id))

      if (!existing) return c.json({ error: 'Category not found' }, 404)

      // Generate new slug if name changed
      let slug = existing.slug
      if (body.name && body.name !== existing.name) {
        slug = await uniqueSlug(body.name, async (candidate) => {
          const exists = await db
            .select()
            .from(categories)
            .where(eq(categories.slug, candidate))
          return exists.length > 0
        })
      }

      const [updated] = await db
        .update(categories)
        .set({
          ...body,
          slug,
          updatedAt: new Date(),
        })
        .where(eq(categories.id, id))
        .returning()

      return c.json({ category: updated })
    } catch (err) {
      console.error('❌ Update category error:', err)
      return c.json({ error: 'Failed to update category' }, 500)
    }
  },
)

// ✅ Delete category (Admin only, prevents deletion if articles exist)
kbCategories.delete(
  '/:id',
  requireAuth,
  requireRole('admin'),
  zValidator('param', categoryIdSchema),
  async (c) => {
    const { id } = c.req.valid('param')

    try {
      const countResult = await db
        .select({ total: count() })
        .from(articles)
        .where(eq(articles.categoryId, id))

      const total = (countResult[0] as any)?.total ?? 0

      if (Number(total) > 0) {
        return c.json(
          { error: 'Category has articles. Please reassign or remove them first.' },
          400,
        )
      }

      await db.delete(categories).where(eq(categories.id, id))
      return c.json({ success: true })
    } catch (err) {
      console.error('❌ Delete category error:', err)
      return c.json({ error: 'Failed to delete category' }, 500)
    }
  },
)