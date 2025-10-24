import jwt, { type SignOptions } from 'jsonwebtoken'
import 'dotenv/config'

// -----------------------------------------------------
// ⚙️ Environment
// -----------------------------------------------------
const RAW_JWT_SECRET = process.env.JWT_SECRET
if (!RAW_JWT_SECRET || RAW_JWT_SECRET === 'change_me_now') {
  console.error('❌ Missing or weak JWT_SECRET — set it properly in .env')
  process.exit(1)
}

// Type it as the exact Secret type expected by jsonwebtoken
const JWT_SECRET: jwt.Secret = RAW_JWT_SECRET

// -----------------------------------------------------
// 🧩 Types
// -----------------------------------------------------
export interface AccessTokenPayload {
  sub: number
  email?: string
  role: 'admin' | 'agent' | 'user'
  iat?: number
  exp?: number
}

export interface RefreshTokenPayload {
  sub: number
  type: 'refresh'
  iat?: number
  exp?: number
}

type Signable = AccessTokenPayload | RefreshTokenPayload

// Use the exact type jsonwebtoken expects for expiresIn
type ExpiresIn = NonNullable<SignOptions['expiresIn']>

// -----------------------------------------------------
// 🧾 Sign Token
// -----------------------------------------------------
/**
 * Sign a JWT with given TTL.
 * @param payload Data to sign (must include sub)
 * @param ttl Token lifetime (e.g. '30m', '7d', 1800)
 */
export const signJWT = (payload: Signable, ttl: ExpiresIn): string => {
  const options: SignOptions = { expiresIn: ttl }
  return jwt.sign(payload, JWT_SECRET, options)
}

/**
 * Sign short-lived access token (default 30m)
 */
export const signAccess = (
  payload: AccessTokenPayload,
  ttl: ExpiresIn = '30m'
): string => {
  return signJWT(payload, ttl)
}

/**
 * Sign long-lived refresh token (default 7d)
 */
export const signRefresh = (
  payload: { sub: number },
  ttl: ExpiresIn = '7d'
): string => {
  const data: RefreshTokenPayload = { sub: payload.sub, type: 'refresh' }
  return signJWT(data, ttl)
}

// -----------------------------------------------------
// 🔍 Verify Token
// -----------------------------------------------------
export const verifyJWT = <T extends object>(token: string): T | null => {
  try {
    return jwt.verify(token, JWT_SECRET) as T
  } catch {
    return null
  }
}

export const verifyAccess = (token: string): AccessTokenPayload | null => {
  const decoded = verifyJWT<AccessTokenPayload>(token)
  if (!decoded || typeof decoded.sub !== 'number') return null
  return decoded
}

export const verifyRefresh = (token: string): RefreshTokenPayload | null => {
  const decoded = verifyJWT<RefreshTokenPayload>(token)
  if (!decoded || decoded.type !== 'refresh' || typeof decoded.sub !== 'number')
    return null
  return decoded
}

// -----------------------------------------------------
// 🧠 Decode (without verification)
// -----------------------------------------------------
export const decodeToken = (token: string): object | null => {
  try {
    return jwt.decode(token) as object | null
  } catch {
    return null
  }
}

// -----------------------------------------------------
// 🧩 Aliases (for backward compatibility)
// -----------------------------------------------------
export const signToken = signAccess
export const verifyToken = verifyAccess
