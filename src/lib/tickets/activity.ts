// back/src/lib/tickets/activity.ts
import { db } from '../../db/index.js'
import { ticketActivity } from '../../db/schema.tickets.js'

type Action =
  | 'created'
  | 'updated'
  | 'assigned'
  | 'commented'
  | 'status_changed'
  | 'priority_changed'
  | 'comment_edited'
  | 'comment_deleted'

export async function logTicketActivity(params: {
  tenantId?: number | null
  ticketId: number
  userId?: number | null
  action: Action
  oldValue?: string | null
  newValue?: string | null
  metadata?: string | null
}) {
  await db.insert(ticketActivity).values({
    tenantId: params.tenantId ?? null,
    ticketId: params.ticketId,
    userId: params.userId ?? null,
    action: params.action,
    oldValue: params.oldValue ?? null,
    newValue: params.newValue ?? null,
    metadata: params.metadata ?? null,
  })
}
