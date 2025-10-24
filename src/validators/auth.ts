import { z } from 'zod'

/**
 * 🔹 Shared input helpers
 */
const emailSchema = z
  .string()
  .min(3)
  .max(254)
  .email('Enter a valid email address')
  .transform((v) => v.trim().toLowerCase())

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(120, 'Name too long')

/**
 * 🔹 Register Schema
 * - Normalizes email
 * - Makes name optional for flexibility
 */
export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema.optional(),
})

/**
 * 🔹 Login Schema
 */
export const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
})

/**
 * 🔹 Update Profile Schema
 */
export const updateProfileSchema = z.object({
  name: nameSchema,
  email: emailSchema,
})

/**
 * 🔹 Derived Types
 */
export type RegisterInput = z.infer<typeof registerSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
