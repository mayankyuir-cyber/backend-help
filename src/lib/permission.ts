import type { AppUser } from '../types/hono.js'

export function isAuthorOrAdmin(user: AppUser, authorId: number) {
  return user.role === 'admin' || user.id === authorId
}
export function isAgentOrAdmin(user?: AppUser) {
  return !!user && (user.role === 'agent' || user.role === 'admin')
}
