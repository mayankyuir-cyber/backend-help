import z from 'zod'

export const dateRangeQuery = z.object({
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
  teamId: z.coerce.number().int().positive().optional(),
  agentId: z.coerce.number().int().positive().optional(),
  format: z.enum(['json', 'csv']).optional().default('json'),
})

export const trendsQuery = z.object({
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
  groupBy: z.enum(['day', 'week', 'month']).default('day'),
  format: z.enum(['json', 'csv']).optional().default('json'),
})

export const idParam = z.object({
  id: z.coerce.number().int().positive(),
})
