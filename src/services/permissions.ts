export type Role = 'admin' | 'agent' | 'user'
export const isAdmin = (r?: string | null): r is 'admin' => r === 'admin'
export const isAgent = (r?: string | null): r is 'agent' => r === 'agent'
export const isPrivileged = (r?: string | null) => isAdmin(r) || isAgent(r)

export function canViewTicket(role: Role, ticketCreatedById: number, userId: number) {
  if (role === 'admin' || role === 'agent') return true
  return ticketCreatedById === userId
}
export function canUpdateTicket(role: Role, ticketCreatedById: number, userId: number) {
  if (role === 'admin' || role === 'agent') return true
  return ticketCreatedById === userId
}
export const canAssignTicket = (role: Role) => role === 'admin' || role === 'agent'
export const canDeleteTicket = (role: Role) => role === 'admin'
export const canCreateInternalNote = (role: Role) => role === 'admin' || role === 'agent'
export function canEditOrDeleteComment(role: Role, authorId: number, userId: number) {
  if (role === 'admin') return true
  return authorId === userId
}
