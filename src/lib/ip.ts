import type { Context } from 'hono'

export function getClientIp(c: Context): string | null {
  const xf = c.req.header('x-forwarded-for')
  if (xf) {
    // first IP in comma-separated list
    const ip = xf.split(',')[0]?.trim()
    if (ip) return ip
  }
  // Hono's request may expose .ip in some adapters; safe fallback:
  const realIp = c.req.header('x-real-ip')
  if (realIp) return realIp
  // last resort (often empty under serverless)
  try {
    // @ts-ignore adapter-dependent
    return (c.req.raw as any)?.ip ?? null
  } catch {
    return null
  }
}
