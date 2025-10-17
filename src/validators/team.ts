// backend/src/validators/team.ts
import { z } from 'zod'

export const createTeamSchema = z.object({
  name: z.string().min(2),
  description: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  maxTicketCapacity: z.number().int().positive().nullable().optional(),
  // Temporary until tenant middleware: allow passing tenantId
  tenantId: z.number().int().nullable().optional(),
})

export const updateTeamSchema = z.object({
  name: z.string().min(2).optional(),
  description: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  maxTicketCapacity: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
})

export const teamIdSchema = z.object({
  id: z.coerce.number().int().positive(),
})


export const addMemberSchema = z.object({
  userId: z.coerce.number().int().positive(),
  role: z.enum(['manager','member']).optional(),
  isActive: z.boolean().optional(),
})

export const memberRoleSchema = z.object({
  role: z.enum(['manager', 'member']),
})

export const memberPathSchema = z.object({
  id: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
})

export const updateMemberSchema = z.object({
  role: z.enum(['manager','member']).optional(),
  isActive: z.boolean().optional(),
})
