
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { HTTPException } from 'hono/http-exception'

// Public & auth routes
import passwordResetRoutes from './routes/password-reset.js'
import authRoutes from './routes/auth.js'
import { kbCategories } from './routes/kb-categories.js'
import kbArticles from './routes/kb-articles.js'
import { kbSearch } from './routes/kb-search.js'
import kbTags from './routes/kb-tags.js'
import { kbFeedback } from './routes/kb-feedback.js'

// Tickets & teams
import ticketRoutes from './routes/tickets.js'
import ticketComments from './routes/ticket-comments.js'
import ticketCategories from './routes/ticket-categories.js'
import ticketStats from './routes/ticket-stats.js'
import ticketAssignmentRoutes from './routes/ticket-assignment.js'
import teamsRoutes from './routes/teams.js'
import agentsRoute from './routes/agents.js'

// Admin
import adminUsersRoute from './routes/admin-users.js'
import { adminStats } from './routes/admin-stats.js'
import { settingsRoute } from './routes/settings.js'

// Notifications
import wsRoutes from './routes/ws.js'
import notificationsRoutes from './routes/notifications.js'
import notificationPrefsRoutes from './routes/notification-preferences.js'
import uploadRoutes from './routes/uploads.js'
import publicSettings from './routes/settings-public.js'

// Types & middleware
import type { AppBindings } from './types/hono.js'
import { withAuthIfPresent } from './middleware/auth.js'
import { rateLimit } from './middleware/rateLimit.js'
import reports from './routes/reports.js'

export const app = new Hono<AppBindings>()

// ---------------- Core middleware ----------------
app.use('*', logger())
app.use(
  '*',
  cors({
    origin: (origin) => origin ?? '*',
    allowHeaders: ['Content-Type', 'Authorization'],
    // Include PUT & HEAD just to be safe with some clients
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
    exposeHeaders: ['*'],
    credentials: true,
  }),
)

// Health
app.get('/health', (c) => c.json({ ok: true }))

// ---------------- Public routes (no auth required) ----------------
app.route('/api/kb/categories', kbCategories)
app.route('/api/kb/articles', kbArticles)
app.route('/api/kb', kbSearch)
app.route('/api/kb/tags', kbTags)
app.route('/api/kb', kbFeedback)

// Auth flows (login/register/refresh/reset) — safe pre-auth
app.route('/api/auth', authRoutes)
app.route('/api/auth', passwordResetRoutes)

// WebSocket endpoint (public upgrade, token validated inside /ws)
app.route('/', wsRoutes) // exposes GET /ws

// ---------------- Attach user (if token is present) BEFORE protected routes ----------------
app.use('*', withAuthIfPresent)

// ---------------- Protected routes ----------------

// Notifications (prefs + items). Both use requireAuth internally.
app.route('/api/notifications', notificationPrefsRoutes)
app.route('/api/notifications', notificationsRoutes)

// Uploads (uses requireAuth internally)
app.route('/api/uploads', uploadRoutes)

// Tickets
app.route('/api/tickets/categories', ticketCategories)
app.route('/api/tickets', ticketRoutes)
app.route('/api/tickets', ticketComments) // /api/tickets/:id/comments
app.route('/api/tickets', ticketStats)    // /api/tickets/stats, /api/tickets/activity

// Teams/Agents/Assignment
app.route('/api/teams', teamsRoutes)
app.route('/api/agents', agentsRoute)
app.route('/', ticketAssignmentRoutes) // defines absolute /api/... paths internally

// ---------------- Admin-only routes ----------------
// Light, global-ish limiter for admin space
const adminLimiter = rateLimit({ windowMs: 60_000, max: 120 })
app.use('/api/admin/*', adminLimiter)
app.route('/api/reports', reports)

app.route('/api/admin/stats', adminStats)
app.route('/api/admin/settings', settingsRoute)
app.route('/api/admin/users', adminUsersRoute)
app.route('/', publicSettings)

// Users

// ---------------- Error handler ----------------
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  console.error(err)
  return c.json({ error: 'Internal Server Error' }, 500)
})

export default app