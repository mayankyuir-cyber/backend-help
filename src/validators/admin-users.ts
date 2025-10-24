import { z } from 'zod'

export const listUsersQuerySchema = z.object({
  search: z.string().trim().optional(),
  role: z.enum(['admin', 'agent', 'user']).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  sort: z.enum(['createdAt', 'updatedAt', 'name', 'email', 'role', 'isActive']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
})

export const patchUserBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    email: z.string().email().optional(),
    role: z.enum(['admin', 'agent', 'user']).optional(),   // ✅ allow role changes
    isActive: z.boolean().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .strict() // reject unknown keys to be safe

export type PatchUserBody = z.infer<typeof patchUserBodySchema>

export const createUserBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().email(),
  role: z.enum(['admin', 'agent', 'user']).default('user'), // ✅ allow setting on create
  sendInvite: z.boolean().default(true).optional(),
})
export type CreateUserBody = z.infer<typeof createUserBodySchema>
