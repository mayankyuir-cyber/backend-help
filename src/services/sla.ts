// backend/src/services/sla.ts
import { db } from '../db/index.js'
import { settings } from '../db/schema.settings.js'
import { ticketCategories } from '../db/schema.ticketCategories.js'
import { eq } from 'drizzle-orm'

type SLAConfig = {
  responseMinutes: number
  resolutionMinutes: number
  atRiskPct: number
}

export async function getGlobalSLA(): Promise<SLAConfig> {
  const rows = await db.select().from(settings)
  const map = new Map(rows.map(r => [r.key, (r.value as any)?.value ?? r.value]))
  const response = toInt(map.get('tickets.sla.responseMinutesDefault'), 60)
  const resolution = toInt(map.get('tickets.sla.resolutionMinutesDefault'), 8 * 60)
  const atRisk = clamp0to100(toInt(map.get('tickets.sla.atRiskThresholdPct'), 20))
  return { responseMinutes: response, resolutionMinutes: resolution, atRiskPct: atRisk }
}

export async function getCategorySLA(categoryId?: number | null): Promise<Partial<SLAConfig>> {
  if (!categoryId) return {}
  const [cat] = await db.select().from(ticketCategories).where(eq(ticketCategories.id, categoryId)).limit(1)
  if (!cat) return {}
  return {
    responseMinutes: cat.slaResponseTime ?? undefined,
    resolutionMinutes: cat.slaResolutionTime ?? undefined,
  }
}

export async function resolveSLA(categoryId?: number | null): Promise<SLAConfig> {
  const g = await getGlobalSLA()
  const c = await getCategorySLA(categoryId)
  return {
    responseMinutes: toInt(c.responseMinutes, g.responseMinutes),
    resolutionMinutes: toInt(c.resolutionMinutes, g.resolutionMinutes),
    atRiskPct: g.atRiskPct,
  }
}

export function addMinutes(base: Date, minutes: number) {
  return new Date(base.getTime() + minutes * 60_000)
}

function toInt(v: any, def: number) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' ? Number(v) : NaN)
  return Number.isFinite(n) ? Math.round(n) : def
}
function clamp0to100(n: number) { return Math.max(0, Math.min(100, n)) }
