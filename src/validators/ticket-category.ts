import { z } from 'zod'
export const createTicketCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  order: z.coerce.number().int().min(0).default(0),
  defaultPriority: z.enum(['low','medium','high','urgent']).default('medium'),
  autoAssignToTeamId: z.number().int().positive().optional(),
  slaResponseTimeMins: z.coerce.number().int().min(1).max(7*24*60).default(240),
  slaResolutionTimeMins: z.coerce.number().int().min(1).max(30*24*60).default(1440),
})
export const updateTicketCategorySchema = createTicketCategorySchema.partial().refine(
  v => Object.keys(v).length > 0, { message: 'No fields to update' }
)
