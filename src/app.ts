import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { HTTPException } from 'hono/http-exception'
import authRoutes from './routes/auth.js'
import { kbCategories } from './routes/kb-categories.js'
import kbArticles from './routes/kb-articles.js'
import { kbSearch } from './routes/kb-search.js'
import kbTags from './routes/kb-tags.js'
import ticketRoutes from './routes/tickets.js'
import ticketComments from './routes/ticket-comments.js'
import ticketCategories from './routes/ticket-categories.js'
import ticketStats from './routes/ticket-stats.js'
import type { AppBindings } from './types/hono.js'
import { withAuthIfPresent } from './middleware/auth.js'
import teamsRoutes from './routes/teams.js'
import ticketAssignmentRoutes from './routes/ticket-assignment.js'
import agentsRoute from './routes/agents.js'
import adminUsersRoute from './routes/admin-users.js'

export const app = new Hono<AppBindings>()

app.use('*', logger())
app.use('*', cors({
  origin: (origin) => origin ?? '*',
  allowHeaders: ['Content-Type', 'Authorization'],
  allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  exposeHeaders: ['*'],
  credentials: true,
}))
app.route('/api/tickets/categories', ticketCategories)

app.use('*', withAuthIfPresent)

app.get('/health', (c) => c.json({ ok: true }))

app.route('/api/auth', authRoutes)
app.route('/api/kb/categories', kbCategories)
app.route('/api/kb/articles', kbArticles)
app.route('/api/kb', kbSearch) 
app.route('/api/kb/tags', kbTags)
app.route('/api/tickets', ticketRoutes)
app.route('/api/tickets', ticketComments) // comments under /api/tickets/:id/comments
app.route('/api/tickets', ticketStats) // /stats and /activity
app.route('/api/teams', teamsRoutes)
app.route('/', ticketAssignmentRoutes) // the router defines absolute paths under /api/...
app.route('/api/agents', agentsRoute)
app.route('/api/admin/users', adminUsersRoute)

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  console.error(err)
  return c.json({ error: 'Internal Server Error' }, 500)
})

export default app 
