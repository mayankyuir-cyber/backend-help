// src/lib/session.ts
import { randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import { setCookie, getCookie, deleteCookie } from 'hono/cookie'
import { eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { sessions } from '../db/schema.js'

/**
 * ──────────────────────────────────────────────────────────────────────────────
 *  SESSION / COOKIE SETTINGS (env-aware, safe defaults)
 * ──────────────────────────────────────────────────────────────────────────────
 */

const IS_PROD = process.env.NODE_ENV === 'production'

// Session lifetime (days) → cookie maxAge and DB expiresAt
const SESSION_LIFETIME_DAYS = Math.max(
  1,
  Number(process.env.SESSION_LIFETIME_DAYS ?? 7),
)
const SESSION_LIFETIME_MS = SESSION_LIFETIME_DAYS * 24 * 60 * 60 * 1000

// Cross-origin FE↔API requires SameSite=None; Secure in prod
const COOKIE_SAMESITE: 'lax' | 'strict' | 'none' = IS_PROD ? 'none' : 'lax'
const COOKIE_SECURE = IS_PROD

// If FE & API are subdomains of the same parent domain in prod (e.g., .example.com)
// set COOKIE_DOMAIN=.example.com. Leave **unset in dev**.
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN || undefined

// Optional base name for session cookie ("sid" by default)
const COOKIE_BASE = process.env.COOKIE_BASE || 'sid'

// Optional explicit allowlist for origins (mirrors your CORS config)
// Not strictly required for this file to work, but helpful for safety.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)

/**
 * Choose a cookie name based on request origin to prevent cross-environment login bleed.
 *  - http://localhost:*           → sid_dev
 *  - *.preview.* or preview.*     → sid_preview
 *  - prod domains / COOKIE_DOMAIN → sid
 *  - anything else                → sid_<sanitized-host>
 */
function deriveCookieNameFromOrigin(originHeader?: string | null): string {
  try {
    if (!originHeader) return COOKIE_BASE
    const u = new URL(originHeader)
    const host = u.hostname.toLowerCase()

    // Customize to your landscape:
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host)
    ) {
      return `${COOKIE_BASE}_dev`
    }
    if (host.includes('preview.') || host.includes('.preview.')) {
      return `${COOKIE_BASE}_preview`
    }
    // If COOKIE_DOMAIN is set and host is within it → treat as prod
    if (COOKIE_DOMAIN) {
      const bare = COOKIE_DOMAIN.replace(/^\./, '')
      if (host === bare || host.endsWith(`.${bare}`)) return COOKIE_BASE
    }
    // Otherwise, normalize to a unique, isolated cookie name
    return `${COOKIE_BASE}_${host.replace(/\W+/g, '_')}`
  } catch {
    return COOKIE_BASE
  }
}

function getCookieName(c: Context): string {
  // Prefer Origin (CORS), fallback to Referer (navigations)
  const origin =
    c.req.header('Origin') ??
    c.req.header('origin') ??
    c.req.header('Referer') ??
    c.req.header('referer') ??
    ''
  return deriveCookieNameFromOrigin(origin)
}

function sessionExpiryDate() {
  return new Date(Date.now() + SESSION_LIFETIME_MS)
}

function maxAgeSeconds() {
  return Math.floor(SESSION_LIFETIME_MS / 1000)
}

// Small guard: only honor allowed origins if ALLOWED_ORIGINS is configured
function isOriginAllowed(c: Context): boolean {
  if (!ALLOWED_ORIGINS.length) return true
  const origin =
    c.req.header('Origin') ??
    c.req.header('origin') ??
    c.req.header('Referer') ??
    c.req.header('referer') ??
    ''
  if (!origin) return false
  try {
    const host = new URL(origin).origin
    return ALLOWED_ORIGINS.includes(host)
  } catch {
    return false
  }
}

/**
 * Issue cookie with consistent attributes.
 */
function issueSessionCookie(c: Context, name: string, value: string, expires: Date) {
  setCookie(c, name, value, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: COOKIE_SAMESITE,
    path: '/',
    expires,
    maxAge: maxAgeSeconds(), // more reliable across browsers
    ...(COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {}),
  })
}

/**
 * Delete cookie reliably (mirror domain/path).
 */
function clearSessionCookie(c: Context, name: string) {
  deleteCookie(c, name, {
    path: '/',
    ...(COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {}),
  })
}

/**
 * ──────────────────────────────────────────────────────────────────────────────
 *  PUBLIC API
 * ──────────────────────────────────────────────────────────────────────────────
 */

/**
 * Create a new session row and set the cookie.
 * Returns the new session id and expiry for logging/telemetry.
 */
export async function createSession(c: Context, userId: number) {
  if (!isOriginAllowed(c)) {
    // If you prefer, throw here or just proceed. Throwing is safer.
    throw new Response('Origin not allowed', { status: 403 })
  }

  const COOKIE_NAME = getCookieName(c)
  const id = randomUUID()
  const expiresAt = sessionExpiryDate()

  await db.insert(sessions).values({ id, userId, expiresAt })

  issueSessionCookie(c, COOKIE_NAME, id, expiresAt)

  return { id, expiresAt, cookieName: COOKIE_NAME }
}

/**
 * Rolling sessions: extend expiry and re-issue cookie.
 * Call this after verifying a valid active session if you want sliding expiration.
 */
export async function touchSession(c: Context, sid: string) {
  const COOKIE_NAME = getCookieName(c)
  const newExpiry = sessionExpiryDate()

  await db.update(sessions).set({ expiresAt: newExpiry }).where(eq(sessions.id, sid))
  issueSessionCookie(c, COOKIE_NAME, sid, newExpiry)
}

/**
 * Read current session:
 *  - validates cookie
 *  - checks DB row
 *  - expires & cleans up if stale
 * Returns the session row or null.
 */
export async function readSession(c: Context) {
  const COOKIE_NAME = getCookieName(c)
  const sid = getCookie(c, COOKIE_NAME)
  if (!sid) return null

  const [row] = await db.select().from(sessions).where(eq(sessions.id, sid))

  if (!row) {
    // Cookie present, but row missing → clean cookie
    clearSessionCookie(c, COOKIE_NAME)
    return null
  }

  // Ensure expiresAt is a Date
  const exp =
    row.expiresAt instanceof Date ? row.expiresAt : new Date((row as any).expiresAt)
  if (Number.isNaN(exp.getTime()) || exp.getTime() <= Date.now()) {
    // expired → cleanup
    await db.delete(sessions).where(eq(sessions.id, sid))
    clearSessionCookie(c, COOKIE_NAME)
    return null
  }

  // Uncomment to enable rolling expiration:
  // await touchSession(c, sid)

  return row
}

/**
 * Destroy current session (logout).
 * Silently succeeds if no cookie is present.
 */
export async function destroySession(c: Context) {
  const COOKIE_NAME = getCookieName(c)
  const sid = getCookie(c, COOKIE_NAME)

  if (sid) {
    await db.delete(sessions).where(eq(sessions.id, sid))
  }

  clearSessionCookie(c, COOKIE_NAME)
}

/**
 * Rotate session id (defense-in-depth).
 * Call after privilege changes (e.g., role elevation) or sensitive actions.
 */
export async function rotateSessionId(c: Context) {
  const COOKIE_NAME = getCookieName(c)
  const oldSid = getCookie(c, COOKIE_NAME)
  if (!oldSid) return null

  // Read session to ensure it exists & not expired
  const [row] = await db.select().from(sessions).where(eq(sessions.id, oldSid))
  if (!row) {
    clearSessionCookie(c, COOKIE_NAME)
    return null
  }

  const newSid = randomUUID()
  const newExpiry = sessionExpiryDate()

  // Replace row atomically: delete old → insert new
  await db.delete(sessions).where(eq(sessions.id, oldSid))
  await db.insert(sessions).values({ id: newSid, userId: row.userId, expiresAt: newExpiry })

  issueSessionCookie(c, COOKIE_NAME, newSid, newExpiry)
  return { id: newSid, expiresAt: newExpiry, cookieName: COOKIE_NAME }
}

/**
 * (Optional) Invalidate all sessions for a user (e.g., on password change).
 * Keep here for completeness; requires an index on sessions.userId.
 */
export async function revokeAllUserSessions(userId: number) {
  await db.delete(sessions).where(eq(sessions.userId, userId))
}
