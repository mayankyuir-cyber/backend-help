// back/tests/health.spec.ts
import { describe, it, expect } from 'vitest'
import app from '../src/app'

describe('health', () => {
  it('GET /health -> 200', async () => {
    const res = await app.request('/health')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
  })
})
