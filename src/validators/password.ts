import { z } from 'zod'

export const requestPasswordResetSchema = z.object({
  email: z.string().email(),
  // optional hint: where to send the user back (if you support multi-tenant/frontend variants)
  redirectBaseUrl: z.string().url().optional(), 
})

export const confirmPasswordResetSchema = z.object({
  token: z.string().min(24), // raw token from email (not hashed)
  password: z.string().min(8).max(128),
})
