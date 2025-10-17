// backend/src/validators/ticketAssignment.ts
import { z } from 'zod'

export const autoAssignSchema = z.object({
  // if provided, we pick an agent from this team; else we use ticket.assigned_to_team_id
  teamId: z.number().int().positive().optional(),
  strategy: z.enum(['least_loaded']).default('least_loaded'),
  respectCapacity: z.boolean().default(true),
})

export const assignToTeamSchema = z.object({
  teamId: z.number().int().positive(),
})

export const reassignSchema = z.object({
  // exactly one of these must be present
  agentId: z.number().int().positive().optional(),
  teamId: z.number().int().positive().optional(),
  reason: z.string().max(500).optional(),
}).refine((d) => (!!d.agentId) !== (!!d.teamId), {
  message: 'Provide exactly one of agentId or teamId',
})

export const bulkAssignSchema = z.object({
  ticketIds: z.array(z.number().int().positive()).min(1),
  agentId: z.number().int().positive().optional(),
  teamId: z.number().int().positive().optional(),
}).refine((d) => (!!d.agentId) !== (!!d.teamId), {
  message: 'Provide exactly one of agentId or teamId',
})
