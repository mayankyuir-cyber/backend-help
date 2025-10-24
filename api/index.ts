import app from '../src/app.js'

export const config = {
  runtime: 'edge', // run on Vercel Edge Runtime (fast, no cold starts)
}

export default app.fetch
