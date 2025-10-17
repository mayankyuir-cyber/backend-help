// src/services/ticket-utils.ts
import { sql } from 'drizzle-orm'
import type { DB } from '../db/index.js'
import { ticketActivity } from '../db/schema.tickets.js'

// Normalize db.execute() results across adapters
function firstRow<T = any>(res: any): T | undefined {
  if (!res) return undefined
  if (Array.isArray(res)) return res[0]                          // some adapters
  if (Array.isArray((res as any).rows)) return (res as any).rows[0] // neon-http / pg
  return undefined
}

/** Make sure the sequence exists (idempotent) */
export async function ensureTicketSequence(db: DB) {
  await db.execute(sql`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'ticket_number_seq') THEN
        CREATE SEQUENCE ticket_number_seq START WITH 1 INCREMENT BY 1;
      END IF;
    END $$;
  `)
}
/** Generate next ticket number like TKT-001234. Self-heals if sequence missing. */
export async function generateNextTicketNumber(db: DB) {
  await ensureTicketSequence(db)
  const res = await db.execute(sql`SELECT nextval('ticket_number_seq') as n`)
  const n = Number((Array.isArray((res as any).rows) ? (res as any).rows[0]?.n : (res as any)[0]?.n) ?? 0)
  const s = String(n).padStart(6, '0')
  return `TKT-${s}`
}

/** Minimal helper for activity logging (safe JSON stringify) */
export async function logTicketActivity(
  db: DB,
  params: {
    tenantId?: number | null
    ticketId: number
    userId?: number | null
    action:
      | 'created'
      | 'updated'
      | 'assigned'
      | 'status_changed'
      | 'priority_changed'
      | 'commented'
      | 'comment_edited'
      | 'comment_deleted'
      | 'deleted'
    oldValue?: unknown
    newValue?: unknown
    metadata?: unknown
  },
) {
  const { tenantId = null, ticketId, userId = null, action, oldValue, newValue, metadata } = params
  await db.insert(ticketActivity).values({
    tenantId,
    ticketId,
    userId,
    action,
    oldValue: oldValue == null ? null : JSON.stringify(oldValue),
    newValue: newValue == null ? null : JSON.stringify(newValue),
    metadata: metadata == null ? null : JSON.stringify(metadata),
  })
}
