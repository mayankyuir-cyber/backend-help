export const Roles = ['admin','agent','user'] as const
export type UserRole = typeof Roles[number]
