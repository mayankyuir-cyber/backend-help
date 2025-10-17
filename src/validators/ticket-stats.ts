import { z } from 'zod'

// keep minimal and independent to avoid extend/refine issues
export const statsQuerySchema = z.object({
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
})

export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export type StatsQuery = z.infer<typeof statsQuerySchema>
export type ActivityQuery = z.infer<typeof activityQuerySchema>
