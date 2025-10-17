// backend/src/validators/teamList.ts
import { z } from 'zod'

export const listTeamsQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  page: z.string().regex(/^\d+$/).transform(Number).optional(),
  limit: z.string().regex(/^\d+$/).transform(Number).optional(),
})

export type ListTeamsQuery = z.infer<typeof listTeamsQuerySchema>
