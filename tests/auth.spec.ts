// back/tests/auth.spec.ts
import { describe, it, expect } from 'vitest'
import app from '../src/app'

describe('auth', () => {
  it('POST /api/auth/login -> 401 for bad creds', async () => {
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'none@example.com', password: 'nope1234' })
    })
    expect(res.status).toBe(401)
  })
})
