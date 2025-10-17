// src/types/hono.ts
export type AppUser = {
  id: number
  email: string
  name: string | null
  role: 'admin' | 'agent' | 'user'
}

export type AppBindings = {
  Variables: {
    user?: AppUser
  }
}
