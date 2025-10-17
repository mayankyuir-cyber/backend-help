import { z } from 'zod'


export const createUserSchema = z.object({
  name: z.string().min(1, 'Name required'),
  email: z.string().email(),
  role: z.enum(['admin', 'agent', 'user']),
})

export const updateUserSchema = z.object({
  role: z.enum(['admin', 'agent', 'user']).optional(),
  isActive: z.boolean().optional(),
  // (optional) allow name/email edits from the same screen:
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
})
