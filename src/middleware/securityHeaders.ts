// back/src/middleware/securityHeaders.ts
import type { Context, Next } from 'hono'

/**
 * Security headers + CSP for Hono.
 * Tweak CSP sources via env to match your asset/CDN providers.
 */
export function securityHeaders() {
  const IS_PROD = process.env.NODE_ENV === 'production'

  // Build a conservative CSP. Adjust as needed for your stack.
  // Add your front-domain(s), API, CDNs, Cloudinary, and websocket origins.
  const APP_ORIGINS = (process.env.CSP_APP_ORIGINS ?? '').trim() // space-separated
  const IMG_CDNS = (process.env.CSP_IMG_CDNS ?? 'https://res.cloudinary.com').trim()
  const SCRIPT_CDNS = (process.env.CSP_SCRIPT_CDNS ?? '').trim()
  const STYLE_CDNS = (process.env.CSP_STYLE_CDNS ?? '').trim()
  const CONNECT_EXTRA = (process.env.CSP_CONNECT_EXTRA ?? '').trim()

  const csp = [
    `default-src 'self' ${APP_ORIGINS}`.trim(),
    // Disallow inline script in prod; relax in dev for Vite HMR if needed.
    IS_PROD
      ? `script-src 'self' ${SCRIPT_CDNS}`.trim()
      : `script-src 'self' 'unsafe-eval' 'unsafe-inline' ${SCRIPT_CDNS}`.trim(),
    // Allow inline styles in dev to avoid fighting with dev tooling; prefer hashes in prod.
    IS_PROD
      ? `style-src 'self' ${STYLE_CDNS}`.trim()
      : `style-src 'self' 'unsafe-inline' ${STYLE_CDNS}`.trim(),
    `img-src 'self' data: blob: ${IMG_CDNS}`.trim(),
    `font-src 'self' data:`.trim(),
    // API + WS endpoints (self + configured extras)
    `connect-src 'self' ${CONNECT_EXTRA} ws: wss:`.trim(),
    // Disallow any framing by default — adjust if you intentionally embed pages
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    // Reduce XSS vector surface
    `object-src 'none'`,
    `form-action 'self'`,
    // Upgrade insecure requests in prod
    IS_PROD ? `upgrade-insecure-requests` : ``,
  ]
    .filter(Boolean)
    .join('; ')

  return async (c: Context, next: Next) => {
    // Core headers
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    c.header(
      'Permissions-Policy',
      // Restrictive defaults; enable per feature as you add them
      'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
    )
    if (IS_PROD) {
      // Enable HSTS only on HTTPS production
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload')
    }
    c.header('Content-Security-Policy', csp)
    await next()
  }
}
