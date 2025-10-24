import { createHash } from 'node:crypto'

const SALT = process.env.FEEDBACK_IP_SALT || 'dev-salt-change-me'

export function ipToHash(ip: string | null | undefined) {
  if (!ip) return null
  return createHash('sha256').update(`${ip}-${SALT}`).digest('hex')
}
