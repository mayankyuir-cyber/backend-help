// back/src/lib/tickets/sla.ts

export type Ticket = {
  id: number
  status: 'open' | 'in_progress' | 'waiting_response' | 'resolved' | 'closed'
  createdAt: Date | string | null
  firstResponseAt: Date | string | null
  resolvedAt: Date | string | null
  closedAt: Date | string | null
  // optional SLA due fields if you have them
  responseDueAt?: Date | string | null
  resolutionDueAt?: Date | string | null
}

export function onStatusChange(prev: Ticket, nextStatus: Ticket['status'], now = new Date()) {
  const patch: Partial<Ticket> = {}
  if (!prev.resolvedAt && nextStatus === 'resolved') patch.resolvedAt = now
  if (!prev.closedAt && nextStatus === 'closed') patch.closedAt = now
  return patch
}

/** Set firstResponseAt on the first agent/internal action (comment or status move), once. */
export function ensureFirstResponse(prev: Ticket, now = new Date()) {
  if (!prev.firstResponseAt) return { firstResponseAt: now }
  return {}
}

/** Cheap at-risk/breached flags derived at read time (no extra storage). */
export function deriveSlaFlags(t: Ticket) {
  const now = new Date()
  const responseDue = t.responseDueAt ? new Date(t.responseDueAt) : null
  const resolutionDue = t.resolutionDueAt ? new Date(t.resolutionDueAt) : null

  const responseBreached = !!(responseDue && now > responseDue && !t.firstResponseAt)
  const responseAtRisk = !!(responseDue && !responseBreached && minutesUntil(responseDue, now) <= 60 && !t.firstResponseAt)

  const resolutionBreached = !!(resolutionDue && now > resolutionDue && t.status !== 'resolved' && t.status !== 'closed')
  const resolutionAtRisk = !!(resolutionDue && !resolutionBreached && minutesUntil(resolutionDue, now) <= 120 && !['resolved','closed'].includes(t.status))

  return {
    responseAtRisk,
    responseBreached,
    resolutionAtRisk,
    resolutionBreached,
  }
}

function minutesUntil(future: Date, from: Date) {
  return Math.round((future.getTime() - from.getTime()) / 60000)
}

// tiny helper to avoid adding a full date-fns dependency
export const time = { minutesUntil, deriveSlaFlags, onStatusChange, ensureFirstResponse }
