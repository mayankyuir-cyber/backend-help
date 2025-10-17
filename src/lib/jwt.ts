import jwt, { JwtPayload } from 'jsonwebtoken'
import 'dotenv/config'  // ✅ must be first
// -----------------------------------------------------
// 🔐 ENV + FALLBACK (never rely on fallback in prod)
// -----------------------------------------------------
const JWT_SECRET = process.env.JWT_SECRET
if (!JWT_SECRET || JWT_SECRET === 'change_me_now') {
  console.warn('⚠️  Missing or weak JWT_SECRET — set it in your .env!')
}
// -----------------------------------------------------
// 🎯 TYPES
// -----------------------------------------------------
export interface AccessTokenPayload {
  sub: number               // user ID
  email?: string
  role: 'admin' | 'agent' | 'user'
  iat?: number
  exp?: number
}
// -----------------------------------------------------
// 🧾 SIGN ACCESS TOKEN
// -----------------------------------------------------
/**
 * Sign a JWT access token.
 * @param payload - Object containing user id/email/role
 * @param ttl - Token lifetime (e.g. '30m', '7d', or numeric seconds)
 */
export const signAccess = (
  payload: AccessTokenPayload,
  ttl: string | number = '30m'
): string => {
  return jwt.sign(payload, JWT_SECRET!, { expiresIn: ttl as any })
}
// -----------------------------------------------------
// 🔍 VERIFY ACCESS TOKEN
// -----------------------------------------------------
/**
 * Verify a JWT and return its payload, or null if invalid/expired.
 */
export const verifyAccess = (token: string): AccessTokenPayload | null => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET!) as any
    // Defensive check: ensure payload.sub exists and is number
    if (!decoded || typeof decoded.sub !== 'number') return null
    return decoded as AccessTokenPayload
  } catch (err) {
    return null
  }
}
// -----------------------------------------------------
// 🧩 ALIASES (backward compatibility)
// -----------------------------------------------------
export const signToken = signAccess
export const verifyToken = verifyAccess