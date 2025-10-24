import 'dotenv/config'
import app from './app.js'
import type { ServerWebSocket } from 'bun'

const port = Number(process.env.PORT) || 3000

console.log('🚀 Starting Bun server...')
console.log(`📝 Environment: ${process.env.NODE_ENV || 'development'}`)
console.log(`🔌 Port: ${port}`)

// Database connection check
const dbUrl = process.env.DATABASE_URL
if (dbUrl) {
  console.log('✅ Database URL found')
  const maskedUrl = dbUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://***:***@')
  console.log(`📊 Database: ${maskedUrl}`)
} else {
  console.warn('⚠️  No DATABASE_URL found in environment')
}

try {
  // Check if running under Bun
  if (typeof Bun === 'undefined' || typeof Bun.serve !== 'function') {
    throw new Error('This entry requires Bun. Run the server with `bun run src/index.ts`.')
  }

  // Start Bun server
  const server = Bun.serve({
    port,
    hostname: '0.0.0.0', // Allow external connections
    
    // WebSocket configuration for Hono
    websocket: {
      message(ws: ServerWebSocket, message: string | Buffer) {
        // Hono manages WebSocket messages internally
      },
      open(ws: ServerWebSocket) {
        // Hono manages WebSocket open events internally
      },
      close(ws: ServerWebSocket, code: number, reason: string) {
        // Hono manages WebSocket close events internally
      },
      drain(ws: ServerWebSocket) {
        // Called when the socket is ready to receive more data
      },
      // Tunables
      idleTimeout: 120, // 2 minutes
      maxPayloadLength: 16 * 1024 * 1024, // 16MB
      backpressureLimit: 1024 * 1024, // 1MB
      perMessageDeflate: false,
    },
    
    // Hand off all requests to Hono
    fetch: app.fetch,
    
    // Error handler
    error(error: Error) {
      console.error('Server error:', error)
      return new Response('Internal Server Error', { status: 500 })
    },
  })

  console.log(`✨ Server running on http://localhost:${server.port}`)
  console.log(`🌐 External: http://0.0.0.0:${server.port}`)
  console.log('🎯 Ready to accept connections (HTTP & WebSocket)')

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n👋 Received ${signal}. Shutting down gracefully...`)
    try {
      server.stop(true) // true = close existing connections gracefully
      console.log('✅ Server stopped')
    } catch (err) {
      console.error('Error during shutdown:', err)
    }
    process.exit(0)
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  
  // Handle uncaught errors
  process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error)
    shutdown('UNCAUGHT_EXCEPTION')
  })
  
  process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason)
  })

} catch (error) {
  console.error('❌ Failed to start server:', error)
  if (error instanceof Error) {
    console.error('Error message:', error.message)
    console.error('Stack trace:', error.stack)
  }
  process.exit(1)
}