// backend/src/routes/settings-public.ts
import { Hono } from 'hono'

const r = new Hono()

/**
 * GET /api/settings
 * Public, read-only settings used by the UI. Keep this non-sensitive.
 * You can later replace the hardcoded defaults with DB-backed values.
 */
r.get('/api/settings', async (c) => {
  const cfg: Record<string, unknown> = {
    // SLA at-risk threshold (percent). Frontend falls back to 20 if unset.
    'tickets.sla.atRiskThresholdPct': Number(process.env.SLA_AT_RISK_PCT ?? 20),
  }
  return c.json(cfg)
})

export default r
