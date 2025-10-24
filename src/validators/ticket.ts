import { z } from 'zod'

const StatusEnum = z.enum(['open', 'in_progress', 'waiting_response', 'resolved', 'closed'])
const PriorityEnum = z.enum(['low', 'medium', 'high', 'urgent'])

export const createTicketSchema = z.object({
  title: z.string().trim().min(5).max(200),
  description: z.string().trim().min(20),
  priority: PriorityEnum.default('medium'),
  categoryId: z.number().int().positive().optional(),
  // May be provided by admins/managers; enforce permission server-side
  assignedToId: z.number().int().positive().optional(),
  assignedToTeamId: z.number().int().positive().optional(),
})

export const updateTicketSchema = z.object({
  title: z.string().trim().min(5).max(200).optional(),
  description: z.string().trim().min(20).optional(),
  priority: PriorityEnum.optional(),
  status: StatusEnum.optional(),
  // enforce who can change these in the route handler
  assignedToId: z.number().int().positive().nullable().optional(),
  assignedToTeamId: z.number().int().positive().nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
})

export const addCommentSchema = z.object({
  comment: z.string().trim().min(1).max(5000),
  isInternal: z.boolean().optional().default(false),
})

/**
 * For assignment APIs where at least one of the assignee fields must be present.
 * Also forbids setting both simultaneously.
 */
export const assignTicketSchema = z.object({
  assignedToId: z.number().int().positive().nullable().optional(),
  assignedToTeamId: z.number().int().positive().nullable().optional(),
})
  .refine(
    (v) => v.assignedToId != null || v.assignedToTeamId != null,
    { message: 'Provide assignedToId or assignedToTeamId', path: ['assignedToId'] }
  )
  .refine(
    (v) => !(v.assignedToId != null && v.assignedToTeamId != null),
    { message: 'Provide exactly one of assignedToId or assignedToTeamId', path: ['assignedToTeamId'] }
  )

/**
 * Filter schema for GET /api/tickets
 * - supports scope=mine|team
 * - supports unassigned=true
 * - supports assignedToId=null (or 'null')
 * - supports assigneeId (alias)
 * - accepts ISO date strings for dateFrom/dateTo
 */
export const ticketFilterSchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),

  status: z.union([StatusEnum, z.array(StatusEnum)]).optional(),
  priority: z.union([PriorityEnum, z.array(PriorityEnum)]).optional(),

  // allow ?assignedToId=null or 'null' to filter unassigned
  assignedToId: z.union([z.coerce.number(), z.literal('null'), z.null()]).optional(),
  assigneeId: z.coerce.number().optional(), // alias for assignedToId (number only)
  assignedToTeamId: z.coerce.number().optional(),
  createdById: z.coerce.number().optional(),

  // use ISO strings in query; convert in handler
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),

  // search term: support q or search (handler can do q ?? search)
  q: z.string().trim().max(200).optional(),
  search: z.string().trim().max(200).optional(),

  scope: z.enum(['mine', 'team']).optional(),
  unassigned: z.coerce.boolean().optional(),

  sortBy: z.enum(['created', 'updated', 'priority']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
})

/**
 * For explicit reassignment flows where exactly one of the two must be provided.
 */
export const reassignTicketSchema = z.object({
  assignedToId: z.number().int().positive().optional(),
  assignedToTeamId: z.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional(),
}).refine(
  (v) => (v.assignedToId != null) !== (v.assignedToTeamId != null),
  { message: 'Provide either assignedToId or assignedToTeamId (exactly one).' }
)
