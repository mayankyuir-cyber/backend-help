import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { tickets } from '../db/schema.tickets.js'
import { userNotificationPrefs } from '../db/schema.notificationPrefs.js'
import { eq } from 'drizzle-orm'
import { sendEmail } from './email.js'
import { ticketCreatedEmail } from './templates/ticketCreatedEmail.js'
import { ticketAssignedEmail } from './templates/ticketAssignedEmail.js'
import { ticketCommentEmail } from './templates/ticketCommentEmail.js'
import { ticketStatusEmail } from './templates/ticketStatusEmail.js'

// 🆕 In-app push (F5)
import { createAndPushNotification } from './inapp.js'

const APP_NAME = process.env.APP_NAME ?? 'Help Desk'
const APP_URL = process.env.APP_URL ?? 'http://localhost:3000'
const EMAIL_ENABLED =
  (process.env.EMAIL_NOTIFICATIONS_ENABLED ?? 'true').toLowerCase() !== 'false'
const INAPP_ENABLED =
  (process.env.INAPP_NOTIFICATIONS_ENABLED ?? 'true').toLowerCase() !== 'false'

async function getPrefs(userId: number) {
  const [row] = await db
    .select()
    .from(userNotificationPrefs)
    .where(eq(userNotificationPrefs.userId, userId))
  return (
    row ?? {
      userId,
      onTicketCreated: true,
      onTicketAssigned: true,
      onTicketComment: true,
      onTicketStatusChanged: true,
    }
  )
}

function ticketUrl(ticketNumber: string | null | undefined, id: number) {
  // Prefer ticketNumber route if your frontend supports it
  const path = `/auth/tickets/${id}`
  return new URL(path, APP_URL).toString()
}

/** Notify the ticket creator that their ticket was created */
export async function notifyTicketCreated(ticketId: number) {
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId))
  if (!t) return
  const [u] = await db.select().from(users).where(eq(users.id, t.createdById!))
  if (!u) return

  const url = ticketUrl(t.ticketNumber, t.id)

  // 🔔 In-app (does not depend on email prefs)
  if (INAPP_ENABLED) {
    try {
      await createAndPushNotification({
        userId: u.id,
        type: 'ticket.created',
        title: `Ticket ${t.ticketNumber ?? `#${t.id}`} created`,
        body: t.title,
        data: { ticketId: t.id, ticketNumber: t.ticketNumber, title: t.title },
      })
    } catch (e) {
      console.error('inapp ticket.created failed', e)
    }
  }

  if (!EMAIL_ENABLED) return
  const prefs = await getPrefs(u.id)
  if (!prefs.onTicketCreated) return

  const { subject, text, html } = ticketCreatedEmail({
    appName: APP_NAME,
    ticketNumber: t.ticketNumber ?? `#${t.id}`,
    title: t.title,
    url,
    creatorName: u.name,
  })
  try {
    await sendEmail({ to: u.email, subject, html, text })
  } catch (e) {
    console.error('email ticket.created failed', e)
  }
}

/** Notify an agent when assigned (directly or via reassignment) */
export async function notifyTicketAssigned(
  ticketId: number,
  newAssigneeUserId?: number | null,
) {
  if (!newAssigneeUserId) return
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId))
  if (!t) return
  const [assignee] = await db
    .select()
    .from(users)
    .where(eq(users.id, newAssigneeUserId))
  if (!assignee) return

  const url = ticketUrl(t.ticketNumber, t.id)

  // 🔔 In-app
  if (INAPP_ENABLED) {
    try {
      await createAndPushNotification({
        userId: assignee.id,
        type: 'ticket.assigned',
        title: `Assigned: ${t.ticketNumber ?? `#${t.id}`}`,
        body: t.title,
        data: { ticketId: t.id, ticketNumber: t.ticketNumber, title: t.title },
      })
    } catch (e) {
      console.error('inapp ticket.assigned failed', e)
    }
  }

  if (!EMAIL_ENABLED) return
  const prefs = await getPrefs(assignee.id)
  if (!prefs.onTicketAssigned) return

  const { subject, text, html } = ticketAssignedEmail({
    appName: APP_NAME,
    ticketNumber: t.ticketNumber ?? `#${t.id}`,
    title: t.title,
    url,
    assigneeName: assignee.name,
  })
  try {
    await sendEmail({ to: assignee.email, subject, html, text })
  } catch (e) {
    console.error('email ticket.assigned failed', e)
  }
}

/** Notify watchers/participants about a new public comment */
export async function notifyTicketComment({
  ticketId,
  commentAuthorId,
  isInternal,
  snippet,
}: {
  ticketId: number
  commentAuthorId: number
  isInternal: boolean
  snippet?: string
}) {
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId))
  if (!t) return

  // Fetch creator and assignee; you may extend to watchers later
  const recipients: number[] = []
  if (t.createdById) recipients.push(t.createdById)
  if (t.assignedToId && t.assignedToId !== t.createdById)
    recipients.push(t.assignedToId)

  // For internal notes: notify only agents/admins (assignee). Creator (end-user) should NOT receive.
  if (isInternal) {
    const only = t.assignedToId ? [t.assignedToId] : []
    recipients.splice(0, recipients.length, ...only)
  }

  // Remove the author themselves (no self-notify/email)
  const filtered = recipients.filter((id) => id !== commentAuthorId)
  if (filtered.length === 0) return

  const [author] = await db
    .select()
    .from(users)
    .where(eq(users.id, commentAuthorId))
  const url = ticketUrl(t.ticketNumber, t.id)

  // 🔔 In-app for each recipient
  if (INAPP_ENABLED) {
    await Promise.all(
      filtered.map(async (uid) => {
        try {
          await createAndPushNotification({
            userId: uid,
            type: 'ticket.comment',
            title: `New comment on ${t.ticketNumber ?? `#${t.id}`}`,
            body: snippet ?? t.title,
            data: {
              ticketId: t.id,
              ticketNumber: t.ticketNumber,
              title: t.title,
              isInternal,
            },
          })
        } catch (e) {
          console.error('inapp ticket.comment failed', e)
        }
      }),
    )
  }

  // 📧 Email (honor prefs)
  if (!EMAIL_ENABLED) return
  for (const uid of filtered) {
    const [rec] = await db.select().from(users).where(eq(users.id, uid))
    if (!rec) continue
    const prefs = await getPrefs(rec.id)
    if (!prefs.onTicketComment) continue

    const { subject, text, html } = ticketCommentEmail({
      appName: APP_NAME,
      ticketNumber: t.ticketNumber ?? `#${t.id}`,
      title: t.title,
      url,
      commenterName: author?.name ?? null,
      snippet,
    })
    try {
      await sendEmail({ to: rec.email, subject, html, text })
    } catch (e) {
      console.error('email ticket.comment failed', e)
    }
  }
}

/** Notify relevant users on status change */
export async function notifyTicketStatusChanged(
  ticketId: number,
  oldStatus: string,
  newStatus: string,
) {
  if (oldStatus === newStatus) return
  const [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId))
  if (!t) return

  const recipients = new Set<number>()
  if (t.createdById) recipients.add(t.createdById)
  if (t.assignedToId) recipients.add(t.assignedToId)

  const url = ticketUrl(t.ticketNumber, t.id)

  // 🔔 In-app
  if (INAPP_ENABLED) {
    await Promise.all(
      Array.from(recipients).map(async (uid) => {
        try {
          await createAndPushNotification({
            userId: uid,
            type: 'ticket.status',
            title: `Status: ${oldStatus} → ${newStatus}`,
            body: t.title,
            data: {
              ticketId: t.id,
              ticketNumber: t.ticketNumber,
              title: t.title,
              oldStatus,
              newStatus,
            },
          })
        } catch (e) {
          console.error('inapp ticket.status failed', e)
        }
      }),
    )
  }

  // 📧 Email (honor prefs)
  if (!EMAIL_ENABLED) return
  for (const uid of recipients) {
    const [rec] = await db.select().from(users).where(eq(users.id, uid))
    if (!rec) continue
    const prefs = await getPrefs(rec.id)
    if (!prefs.onTicketStatusChanged) continue

    const { subject, text, html } = ticketStatusEmail({
      appName: APP_NAME,
      ticketNumber: t.ticketNumber ?? `#${t.id}`,
      title: t.title,
      url,
      oldStatus,
      newStatus,
    })
    try {
      await sendEmail({ to: rec.email, subject, html, text })
    } catch (e) {
      console.error('email ticket.status failed', e)
    }
  }
}
