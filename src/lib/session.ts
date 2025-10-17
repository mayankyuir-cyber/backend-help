import { randomUUID } from 'node:crypto'
import { db } from '../db/index.js'
import { sessions } from '../db/schema.js'
import { eq } from 'drizzle-orm'
import type { Context } from 'hono'
import { setCookie, getCookie, deleteCookie } from 'hono/cookie'

const COOKIE_NAME = 'sid'
const SESSION_LIFETIME_DAYS = 7

export async function createSession(c: Context, userId: number) {
  const id = randomUUID()
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_DAYS * 24 * 60 * 60 * 1000)
  await db.insert(sessions).values({ id, userId, expiresAt })
  setCookie(c, COOKIE_NAME, id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  })
  return { id, expiresAt }
}

export async function readSession(c: Context) {
  const sid = getCookie(c, COOKIE_NAME)
  if (!sid) return null
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sid))
  if (!row) return null
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    // expired → cleanup
    await db.delete(sessions).where(eq(sessions.id, sid))
    return null
  }
  return row
}

export async function destroySession(c: Context) {
  const sid = getCookie(c, COOKIE_NAME)
  if (sid) {
    await db.delete(sessions).where(eq(sessions.id, sid))
    deleteCookie(c, COOKIE_NAME, { path: '/' })
  }
}
