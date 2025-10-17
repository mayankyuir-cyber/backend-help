import { z } from 'zod'

// ✅ Generic ID schema (int > 0)
export const idSchema = z.number().int().positive()

// ✅ Slug schema
export const slugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid slug format')
  .max(120)

// ✅ Pagination schema
export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
})

// ✅ Sort schema
export const sortSchema = z.object({
  sortBy: z.enum(['createdAt', 'updatedAt', 'views']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
})
export const idParam = z.object({
  id: z.coerce.number().int().positive(),
})

export const userIdParam = z.object({
  userId: z.coerce.number().int().positive(),
})

export const teamIdParam = z.object({
  teamId: z.coerce.number().int().positive(),
})

export const ticketIdParam = z.object({
  ticketId: z.coerce.number().int().positive(),
})