import { betterAuth } from 'better-auth'
import { db } from '../db/index.js'
import { users, sessions } from '../db/schema.js'
import type { InferInsertModel } from 'drizzle-orm'

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET!,
  baseURL: process.env.BETTER_AUTH_URL!,
  database: {
    // Drizzle adapter: Better-Auth autodetects tables when named conventionally
    // For explicit mapping, see Better-Auth Drizzle docs
    client: db as any,
  },
  emailAndPassword: { enabled: true },
  session: {
    // server-side sessions table (httpOnly refresh cookie optional later)
    // We'll still mint a short-lived access token for the SPA
  },
})

// Helper to create a user row (used by /register)
export async function createUser(input: { email: string; name: string; passwordHash: string }) {
  const row: InferInsertModel<typeof users> = {
    email: input.email, name: input.name, passwordHash: input.passwordHash, role: 'user',
  }
  const res = await db.insert(users).values(row).returning()
  return res[0]
}
