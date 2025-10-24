import { db } from '../db/index.js'
import { notifications } from '../db/schema.notifications.js'
import { pushToUser } from '../realtime/broker.js'
import { eq } from 'drizzle-orm'

type NewNotif = {
  userId: number
  type: string
  title: string
  body?: string
  data?: Record<string, any>
}

/** Persist and push live to connected clients */
export async function createAndPushNotification(input: NewNotif) {
  const [row] = await db.insert(notifications).values({
    userId: input.userId,
    type: input.type,
    title: input.title,
    body: input.body,
    data: input.data ?? null,
  }).returning()

  if (!row) {
    throw new Error('Failed to create notification')
  }

  // push over WS to online clients
  pushToUser(row.userId, { type: 'notification:new', payload: row })
  return row
}

/** Mark read and notify UI about unread count change */
export async function markRead(userId: number, notifId: number) {
  const [row] = await db.update(notifications)
    .set({ readAt: new Date() })
    .where(eq(notifications.id, notifId))
    .returning()
  
  if (!row) {
    throw new Error('Notification not found')
  }
  
  pushUnreadCount(userId)
  return row
}

export async function markAllRead(userId: number) {
  await db.execute(`update notifications set read_at = now() where user_id = ${userId} and read_at is null;`)
  pushUnreadCount(userId)
}

export function pushUnreadCount(userId: number) {
  pushToUser(userId, { type: 'notification:unread-bump' })
}