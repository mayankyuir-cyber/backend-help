import 'dotenv/config'
import app from './app.js'

const port = Number(process.env.PORT) || 3000

console.log('🚀 Starting Bun server...')
console.log(`📝 Environment: ${process.env.NODE_ENV || 'development'}`)
console.log(`🔌 Port: ${port}`)

// Database connection check
const dbUrl = process.env.DATABASE_URL
if (dbUrl) {
  console.log('✅ Database URL found')
  // Mask sensitive parts of the URL
  const maskedUrl = dbUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://***:***@')
  console.log(`📊 Database: ${maskedUrl}`)
} else {
  console.warn('⚠️  No DATABASE_URL found in environment')
}

try {
  // @ts-expect-error - Bun is not available in Node.js types
  Bun.serve({ fetch: app.fetch, port })
  console.log(`✨ Server running on Bun at http://localhost:${port}`)
  console.log('🎯 Ready to accept connections')
} catch (error) {
  console.error('❌ Failed to start server:', error)
  process.exit(1)
}