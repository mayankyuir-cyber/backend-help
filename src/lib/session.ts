// back/src/lib/session.ts
// Updated: improved safety, robust DB handling, explicit limits on selects,
// better error handling, and small performance/clarity tweaks.
// No external dependencies required beyond existing ones.

import { randomUUID } from 'node:crypto'
import type { Context } from 'hono'
import { setCookie, getCookie, deleteCookie } from 'hono/cookie'
import { eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { sessions } from '../db/schema.js'

/**
 * SESSION / COOKIE SETTINGS (env-aware, safe defaults)
 */

const IS_PROD = process.env.NODE_ENV === 'production'

// Session lifetime (days) → cookie maxAge and DB expiresAt
const SESSION_LIFETIME_DAYS = Math.max(1, Number(process.env.SESSION_LIFETIME_DAYS ?? 7))
const SESSION_LIFETIME_MS = SESSION_LIFETIME_DAYS * 24 * 60 * 60 * 1000

// Sliding expiration toggle
const SESSION_ROLLING = String(process.env.SESSION_ROLLING ?? 'false').toLowerCase() === 'true'

// SameSite override if needed; default: None in prod, Lax in dev
const ENV_SAMESITE = (process.env.COOKIE_SAMESITE ?? '').toLowerCase() as 'lax' | 'strict' | 'none' | ''
const COOKIE_SAMESITE: 'lax' | 'strict' | 'none' = (ENV_SAMESITE as any) || (IS_PROD ? 'none' : 'lax')
const COOKIE_SECURE = IS_PROD

// Optional cookie domain for cross-subdomain sharing (e.g., .example.com)
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN || undefined

// Optional base name for session cookie ("sid" by default)
const COOKIE_BASE = process.env.COOKIE_BASE || 'sid'

// ALLOWED_ORIGINS CSV (optional)
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)

// Enforce HTTPS origin issuance in prod if desired
const ENFORCE_HTTPS_ORIGIN = String(process.env.ENFORCE_HTTPS_ORIGIN ?? (IS_PROD ? 'true' : 'false')).toLowerCase() === 'true'

/* ---------- helpers ---------- */

function deriveCookieNameFromOrigin(originHeader?: string | null): string {
  try {
    if (!originHeader) return COOKIE_BASE
    const u = new URL(originHeader)
    const host = u.hostname.toLowerCase()

    if (host === 'localhost' || host.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      return `${COOKIE_BASE}_dev`
    }

    if (host.includes('preview.') || host.includes('.preview.')) return `${COOKIE_BASE}_preview`

    if (COOKIE_DOMAIN) {
      const bare = COOKIE_DOMAIN.replace(/^\./, '')
      if (host === bare || host.endsWith(`.${bare}`)) return COOKIE_BASE
    }

    return `${COOKIE_BASE}_${host.replace(/\W+/g, '_')}`
  } catch {
    return COOKIE_BASE
  }
}

function getRequestOriginLike(c: Context): string {
  return (
    c.req.header('Origin') ??
    c.req.header('origin') ??
    c.req.header('Referer') ??
    c.req.header('referer') ??
    ''
  )
}

function getCookieName(c: Context): string {
  return deriveCookieNameFromOrigin(getRequestOriginLike(c))
}

function sessionExpiryDate(): Date {
  return new Date(Date.now() + SESSION_LIFETIME_MS)
}

function maxAgeSeconds(): number {
  return Math.floor(SESSION_LIFETIME_MS / 1000)
}

function isOriginAllowed(c: Context): boolean {
  if (!ALLOWED_ORIGINS.length) return true
  const originLike = getRequestOriginLike(c)
  if (!originLike) return false
  try {
    const origin = new URL(originLike).origin
    return ALLOWED_ORIGINS.includes(origin)
  } catch {
    return false
  }
}

/**
 * Return cookie key to set.
 * Use __Host- prefix only when secure and domainless in prod for safety.
 */
function cookieKeyForSet(c: Context): string {
  const base = getCookieName(c)
  const canUseHostPrefix = IS_PROD && COOKIE_SECURE && !COOKIE_DOMAIN
  return canUseHostPrefix ? `__Host-${base}` : base
}

/** Build an ordered, de-duplicated candidate list for reading cookies. */
function candidateCookieNames(c: Context): string[] {
  const derived = getCookieName(c)
  const set = new Set<string>()
  const add = (n: string | undefined) => { if (n) { set.add(n); set.add(`__Host-${n}`) } }

  add(COOKIE_BASE)
  add(`${COOKIE_BASE}_dev`)
  add(`${COOKIE_BASE}_preview`)
  add(derived)

  const originLike = getRequestOriginLike(c)
  try {
    if (originLike) {
      const host = new URL(originLike).hostname.toLowerCase().replace(/\W+/g, '_')
      if (host) add(`${COOKIE_BASE}_${host}`)
    }
  } catch {}

  return Array.from(set)
}

/* ---------- cookie ops ---------- */

function issueSessionCookie(c: Context, name: string, value: string, expires: Date) {
  setCookie(c, name, value, {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: COOKIE_SAMESITE,
    path: '/',
    expires,
    maxAge: maxAgeSeconds(),
    ...(COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {}),
  })
}

function clearSessionCookie(c: Context, name: string) {
  try {
    deleteCookie(c, name, {
      path: '/',
      ...(COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {}),
    })
  } catch {
    // best-effort
  }
}

/* ---------- public API ---------- */

/**
 * Create session row + set cookie.
 * Throws a Response(403) if origin not allowed, or 400 if HTTPS required and missing.
 */
export async function createSession(c: Context, userId: number) {
  if (!isOriginAllowed(c)) {
    throw new Response('Origin not allowed', { status: 403 })
  }

  if (ENFORCE_HTTPS_ORIGIN && IS_PROD) {
    const originLike = getRequestOriginLike(c)
    try {
      const u = new URL(originLike)
      if (u.protocol !== 'https:') throw new Response('HTTPS required', { status: 400 })
    } catch {
      // no/invalid origin -> reject in strict prod
      throw new Response('HTTPS required', { status: 400 })
    }
  }

  const COOKIE_NAME = cookieKeyForSet(c)
  const id = randomUUID()
  const expiresAt = sessionExpiryDate()

  // Insert row; best-effort error handling so we don't leak implementation errors to client
  try {
    await db.insert(sessions).values({ id, userId, expiresAt })
    issueSessionCookie(c, COOKIE_NAME, id, expiresAt)
  } catch (err) {
    // Attempt to cleanup any partial state and rethrow a sanitized error
    try { await db.delete(sessions).where(eq(sessions.id, id)) } catch {}
    throw new Response('Failed to create session', { status: 500 })
  }

  return { id, expiresAt, cookieName: COOKIE_NAME }
}

/**
 * Extend expiry for sliding sessions.
 * If sid not found nothing happens (idempotent).
 */
export async function touchSession(c: Context, sid: string) {
  const COOKIE_NAME = cookieKeyForSet(c)
  const newExpiry = sessionExpiryDate()
  try {
    await db.update(sessions).set({ expiresAt: newExpiry }).where(eq(sessions.id, sid))
    issueSessionCookie(c, COOKIE_NAME, sid, newExpiry)
  } catch {
    // best-effort; don't throw to avoid breaking request flows
  }
}

/**
 * Read current session from cookie list, validate DB row & expiry.
 * Returns session row (object) or null.
 */
export async function readSession(c: Context) {
  const names = candidateCookieNames(c)
  let sid: string | undefined
  let usedName: string | undefined

  for (const n of names) {
    const v = getCookie(c, n)
    if (v) { sid = v; usedName = n; break }
  }
  if (!sid || !usedName) return null

  try {
    // Ensure single-row read
    const rows = await db.select().from(sessions).where(eq(sessions.id, sid)).limit(1)
    const row = (rows && rows[0]) || null
    if (!row) {
      // cookie present but no row: clear cookie
      clearSessionCookie(c, usedName)
      return null
    }

    const exp = row.expiresAt instanceof Date ? row.expiresAt : new Date((row as any).expiresAt)
    if (Number.isNaN(exp.getTime()) || exp.getTime() <= Date.now()) {
      // expired → cleanup
      try { await db.delete(sessions).where(eq(sessions.id, sid)) } catch {}
      clearSessionCookie(c, usedName)
      return null
    }

    // Optionally support sliding expiry
    if (SESSION_ROLLING) {
      // touchSession is non-blocking for performance
      touchSession(c, sid).catch(() => { /* ignore */ })
    }

    return row
  } catch {
    // On DB errors, avoid leaking details — return null so auth will fail gracefully.
    clearSessionCookie(c, usedName)
    return null
  }
}

/**
 * Destroy current session (logout). Clears all candidate cookie names.
 */
export async function destroySession(c: Context) {
  const names = candidateCookieNames(c)

  let sid: string | undefined
  for (const n of names) {
    const v = getCookie(c, n)
    if (v) { sid = v; break }
  }

  if (sid) {
    try { await db.delete(sessions).where(eq(sessions.id, sid)) } catch { /* ignore */ }
  }

  // Clear all possible cookie variants (best-effort; not an expensive op)
  for (const n of names) clearSessionCookie(c, n)

  return { ok: true }
}

/**
 * Rotate current session id (defense-in-depth).
 * Deletes old session row and creates a new one with identical userId and fresh expiry.
 */
export async function rotateSessionId(c: Context) {
  const names = candidateCookieNames(c)
  let oldSid: string | undefined
  let usedName: string | undefined
  for (const n of names) {
    const v = getCookie(c, n)
    if (v) { oldSid = v; usedName = n; break }
  }
  if (!oldSid || !usedName) return null

  try {
    const rows = await db.select().from(sessions).where(eq(sessions.id, oldSid)).limit(1)
    const row = (rows && rows[0]) || null
    if (!row) {
      clearSessionCookie(c, usedName)
      return null
    }

    const newSid = randomUUID()
    const newExpiry = sessionExpiryDate()

    // Use delete + insert to avoid DB-specific upsert semantics
    await db.delete(sessions).where(eq(sessions.id, oldSid))
    await db.insert(sessions).values({ id: newSid, userId: row.userId, expiresAt: newExpiry })

    const setName = cookieKeyForSet(c)
    issueSessionCookie(c, setName, newSid, newExpiry)
    // Clear legacy names
    for (const n of names) if (n !== setName) clearSessionCookie(c, n)

    return { id: newSid, expiresAt: newExpiry, cookieName: setName }
  } catch {
    // on error, try to clear cookies and return null
    for (const n of names) clearSessionCookie(c, n)
    return null
  }
}

/**
 * Revoke all sessions for a user (useful after password reset).
 * Note: ensure sessions.userId is indexed for performance on large tables.
 */
export async function revokeAllUserSessions(userId: number) {
  try {
    await db.delete(sessions).where(eq(sessions.userId, userId))
  } catch {
    // best-effort
  }
}
