import { z } from 'zod'

export const createTicketSchema = z.object({
  title: z.string().min(5).max(200),
  description: z.string().min(20),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  categoryId: z.number().int().positive().optional(),
  assignedToId: z.number().int().positive().optional(),
  assignedToTeamId: z.number().int().positive().optional(),
})

export const updateTicketSchema = z.object({
  title: z.string().min(5).max(200).optional(),
  description: z.string().min(20).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  status: z.enum(['open', 'in_progress', 'waiting_response', 'resolved', 'closed']).optional(),
  // assignment/category should be enforced server-side by role (admin/manager)
  assignedToId: z.number().int().positive().nullable().optional(),
  assignedToTeamId: z.number().int().positive().nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
})

/**
 * Filter schema for GET /api/tickets with explicit sort controls and flexible filters.
 * - supports: scope=mine|team
 * - supports: unassigned=true
 * - supports: assignedToId=null (or 'null')
 * - supports: assigneeId (alias)
 */


export const addCommentSchema = z.object({
  comment: z.string().min(1).max(5000),
  isInternal: z.boolean().default(false),
})

export const assignTicketSchema = z.object({
  assignedToId: z.number().int().positive().nullable().optional(),
  assignedToTeamId: z.number().int().positive().nullable().optional(),
}).refine((val) => val.assignedToId !== undefined || val.assignedToTeamId !== undefined, {
  message: 'Provide assignedToId or assignedToTeamId',
  path: ['assignedToId'],
})
export const ticketFilterSchema = z.object({
  page: z.coerce.number().min(1).optional(),
  limit: z.coerce.number().min(1).max(200).optional(),
  status: z.union([z.enum(['open','in_progress','waiting_response','resolved','closed']), z.array(z.enum(['open','in_progress','waiting_response','resolved','closed']))]).optional(),
  priority: z.union([z.enum(['low','medium','high','urgent']), z.array(z.enum(['low','medium','high','urgent']))]).optional(),
  assignedToId: z.union([z.coerce.number(), z.null()]).optional(),
  assigneeId: z.coerce.number().optional(), // alias
  assignedToTeamId: z.coerce.number().optional(),
  createdById: z.coerce.number().optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  search: z.string().max(200).optional(),
  scope: z.enum(['mine','team']).optional(),
  unassigned: z.coerce.boolean().optional(),
  sortBy: z.enum(['created','updated','priority']).optional(),
  sortOrder: z.enum(['asc','desc']).optional(),
})