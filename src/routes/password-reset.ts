import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { passwordResetTokens, PASSWORD_RESET_TTL_MINUTES } from '../db/schema.passwordReset.js'
import { eq, and, isNull, gt } from 'drizzle-orm'
import { requestPasswordResetSchema, confirmPasswordResetSchema } from '../validators/password.js'
import { sendEmail } from '../services/email.js'
import { resetPasswordEmailTemplate } from '../services/templates/resetPasswordEmail.js'
import { hashPassword } from '../lib/password.js'
import crypto from 'node:crypto'
import { revokeAllUserSessions } from '../lib/session.js' // <-- added import

const r = new Hono()

/**
 * POST /api/auth/password/reset/request
 * Always return 200 to avoid leaking user existence.
 * - Generates one-time token (sha256 stored)
 * - Invalidates previous unused tokens for safety (optional)
 * - Emails link with token (as query param) to user
 */
r.post('/password/reset/request', zValidator('json', requestPasswordResetSchema), async (c) => {
  const { email, redirectBaseUrl } = c.req.valid('json')
  const ip = c.req.header('x-forwarded-for') ?? c.req.header('x-real-ip') ?? c.req.header('cf-connecting-ip') ?? undefined
  const ua = c.req.header('user-agent') ?? undefined

  // Look up user (don't reveal existence)
  const [u] = await db.select().from(users).where(eq(users.email, email))
  if (!u) {
    // Pretend success
    return c.json({ ok: true })
  }

  // Generate raw token (not stored), store sha256(token)
  const rawToken = crypto.randomBytes(32).toString('hex')
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000)

  // Optional: invalidate existing unused tokens by marking usedAt = now (soft revoke)
  try {
    await db.update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(passwordResetTokens.userId, u.id), isNull(passwordResetTokens.usedAt)))
  } catch (e) {
    console.error('Failed to invalidate previous password reset tokens:', e)
    // proceed — we do not want to fail the request for this
  }

  // Insert new token
  try {
    await db.insert(passwordResetTokens).values({
      userId: u.id,
      tokenHash,
      expiresAt,
      requestedIp: ip,
      requestedUserAgent: ua,
      createdAt: new Date(),
    })
  } catch (e) {
    console.error('Failed to insert password reset token:', e)
    // still return ok to caller to avoid leaking info
    return c.json({ ok: true })
  }

  // Build reset URL
  const base = redirectBaseUrl ?? process.env.APP_URL ?? 'http://localhost:3000'
  const url = new URL('/reset-password', base)
  url.searchParams.set('token', rawToken)

  // Send email
  const { html, text } = resetPasswordEmailTemplate({
    appName: process.env.APP_NAME ?? 'Help Desk',
    resetUrl: url.toString(),
    expiresMinutes: PASSWORD_RESET_TTL_MINUTES,
  })

  try {
    await sendEmail({
      to: u.email,
      subject: 'Reset your password',
      html,
      text,
    })
  } catch (err) {
    // Do not leak errors to caller
    console.error('email send error:', err)
  }

  return c.json({ ok: true })
})

/**
 * POST /api/auth/password/reset/confirm
 * Body: { token, password }
 * - Hash token, find valid unused token not expired
 * - Set new passwordHash, mark token used, revoke other outstanding tokens
 * - Revoke all active sessions for the user (force re-login)
 */
r.post('/password/reset/confirm', zValidator('json', confirmPasswordResetSchema), async (c) => {
  const { token, password } = c.req.valid('json')
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
  const now = new Date()

  // Find valid token
  const rows = await db
    .select({ id: passwordResetTokens.id, userId: passwordResetTokens.userId, expiresAt: passwordResetTokens.expiresAt })
    .from(passwordResetTokens)
    .where(and(
      eq(passwordResetTokens.tokenHash, tokenHash),
      isNull(passwordResetTokens.usedAt),
      gt(passwordResetTokens.expiresAt, now),
    ))
    .limit(1)

  const t = rows[0]
  if (!t) {
    return c.json({ error: 'Invalid or expired token' }, 400)
  }

  // Update password (hash)
  const passwordHash = await hashPassword(password)
  try {
    await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, t.userId))
  } catch (e) {
    console.error('Failed to update user password:', e)
    return c.json({ error: 'Unable to update password' }, 500)
  }

  // Mark this token as used
  try {
    await db.update(passwordResetTokens).set({ usedAt: now }).where(eq(passwordResetTokens.id, t.id))
  } catch (e) {
    console.error('Failed to mark password reset token used:', e)
    // continue — token marking failure should not leave old password usable, but we log
  }

  // Revoke any other outstanding tokens for this user
  try {
    await db.update(passwordResetTokens)
      .set({ usedAt: now })
      .where(and(eq(passwordResetTokens.userId, t.userId), isNull(passwordResetTokens.usedAt)))
  } catch (e) {
    console.error('Failed to revoke other password reset tokens:', e)
  }

  // Invalidate all sessions for this user so they must re-authenticate.
  try {
    await revokeAllUserSessions(t.userId)
  } catch (e) {
    console.error('Failed to revoke user sessions after password reset:', e)
    // don't fail the whole request for this; we've already updated password
  }

  return c.json({ ok: true })
})

export default r
