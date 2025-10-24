import * as Sentry from '@sentry/node'
import { nodeProfilingIntegration } from '@sentry/profiling-node'

let _inited = false

export function initSentry() {
  if (_inited || !process.env.SENTRY_DSN) return
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENV || process.env.NODE_ENV,
    integrations: [
      // traces and profiling
      Sentry.httpIntegration(),
      Sentry.prismaIntegration?.(), // safe if you add Prisma later (noop if missing)
      nodeProfilingIntegration(),
    ].filter(Boolean) as any,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
    profilesSampleRate: Number(process.env.SENTRY_PROFILES_SAMPLE_RATE ?? 0),
    release: process.env.SERVICE_VERSION,
  })
  _inited = true
}

export function captureError(e: any) {
  try { Sentry.captureException(e) } catch {}
}
