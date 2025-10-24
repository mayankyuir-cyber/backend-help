// src/types/hono.ts

export type AppUser = {
  id: number
  email: string
  name: string
  role: 'admin' | 'agent' | 'user'
}

export type AppBindings = {
  Variables: {
    user: AppUser | undefined
    authFailed?: boolean
    reqId?: string
    startedAt?: number
  }
}