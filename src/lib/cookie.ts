// back/src/lib/cookie.ts
import type { Context } from 'hono'
import { setCookie, getCookie, deleteCookie } from 'hono/cookie'

const IS_PROD = process.env.NODE_ENV === 'production'

export const DEFAULT_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'sid'
export const LEGACY_COOKIE_NAMES = (process.env.SESSION_COOKIE_ALIASES || '').split(',').filter(Boolean)

/**
 * cookieOptions: central canonical cookie options
 * - httpOnly: true (server-only)
 * - secure: true in production
 * - sameSite: 'none' in production (for cross-origin frontends) else 'lax'
 * - path: '/'
 * - domain: optional via COOKIE_DOMAIN env var
 */
export function cookieOptions() {
  const opts: Record<string, unknown> = {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: IS_PROD ? 'none' : 'lax',
    path: '/',
  }
  if (process.env.COOKIE_DOMAIN) opts.domain = process.env.COOKIE_DOMAIN
  return opts
}

/** Issue an httpOnly session cookie */
export function issueSessionCookie(c: Context, name: string, value: string, expires: Date) {
  setCookie(c, name, value, { ...cookieOptions(), expires })
}

/** Clear a cookie (best-effort) */
export function clearSessionCookie(c: Context, name: string) {
  try {
    deleteCookie(c, name, { path: '/' })
  } catch (err) {
    // ignore
  }
}

/** Read session cookie - tries canonical then aliases */
export function readSessionCookie(c: Context): string | null {
  const candidates = [process.env.SESSION_COOKIE_NAME || DEFAULT_COOKIE_NAME, ...(LEGACY_COOKIE_NAMES || [])]
  for (const n of candidates) {
    const v = getCookie(c, n)
    if (v) return v
  }
  return null
}
