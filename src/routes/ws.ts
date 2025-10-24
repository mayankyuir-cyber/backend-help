// backend/src/routes/ws.ts
import { Hono } from 'hono'
import { upgradeWebSocket, websocket } from 'hono/bun'
import { verifyToken } from '../lib/jwt.js'
import { addConnection, removeConnection } from '../realtime/broker.js'

const ws = new Hono()

ws.get(
  '/ws',
  upgradeWebSocket((c) => {
    const url = new URL(c.req.url)
    const token = url.searchParams.get('token') || ''

    let userId: number | null = null
    try {
      const payload = verifyToken(token) as any
      // accept either { id } or { sub }
      const raw = payload?.id ?? payload?.sub
      userId = typeof raw === 'string' ? Number(raw) : raw
      if (!userId || !Number.isFinite(userId)) throw new Error('bad token')
    } catch {
      return {
        onOpen: (_evt, s) => s.close(),
        onMessage() {},
        onClose() {},
      }
    }

    return {
      onOpen(_evt, socket) {
        const conn = { send: (s: string) => socket.send(s) }
        addConnection(userId!, conn)

        socket.send(JSON.stringify({ type: 'hello', now: Date.now() }))

        const iv = setInterval(() => {
          try { socket.send(JSON.stringify({ type: 'ping', t: Date.now() })) } catch {}
        }, 25000)

        socket.close = () => {
          clearInterval(iv)
          removeConnection(userId!, conn)
        }
      },
      onMessage() {},
      onClose() {},
    }
  }),
)

export default ws
