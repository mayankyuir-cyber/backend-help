import { describe, it, expect } from 'vitest'
import { app } from '../src/app'

// Random email per run to avoid conflicts
const rand = Math.random().toString(36).slice(2)
const email = `test_${rand}@example.com`
const password = 'password123'
const name = 'Test User'

describe('Auth E2E', () => {
  it('health check', async () => {
    const res = await app.request('/health', { method: 'GET' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
  })

  it('register -> login -> me', async () => {
    // Register
    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, name })
    })
    expect(reg.status).toBe(201)
    const regBody = await reg.json()
    expect(regBody.ok).toBe(true)
    expect(regBody.user.email).toBe(email)

    // Login
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    })
    expect(login.status).toBe(200)
    const loginBody = await login.json()
    expect(loginBody.token).toBeTypeOf('string')
    expect(loginBody.user.email).toBe(email)

    // Me
    const me = await app.request('/api/auth/me', {
      method: 'GET',
      headers: { authorization: `Bearer ${loginBody.token}` }
    })
    expect(me.status).toBe(200)
    const meBody = await me.json()
    expect(meBody.user.email).toBe(email)
    expect(meBody.user.passwordHash).toBeUndefined()
  })

  it('logout (placeholder)', async () => {
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    })
    const { token } = await login.json()

    const logout = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` }
    })
    expect(logout.status).toBe(200)
  })
})
