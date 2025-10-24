import pino from 'pino'

const IS_DEV = process.env.NODE_ENV !== 'production'
const LOG_PRETTY = (process.env.LOG_PRETTY ?? (IS_DEV ? 'true' : 'false')) === 'true'

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (IS_DEV ? 'debug' : 'info'),
  base: {
    service: process.env.SERVICE_NAME ?? 'helpdesk-api',
    version: process.env.SERVICE_VERSION ?? '0.0.0',
  },
  transport: LOG_PRETTY
    ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
    : undefined,
})
