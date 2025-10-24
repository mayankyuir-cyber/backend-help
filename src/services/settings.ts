// backend/src/services/settings.ts
import { eq, inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import { settings, settingsAudit } from '../db/schema.settings.js'
import type { SettingsUpdatePayload } from '../validators/settings.js'

const SUPPORTED_KEYS = new Set([
  // General / Locale
  'app.name',
  'locale.default',
  'timezone.default',

  // Tickets
  'tickets.defaultPriority',
  'tickets.autoCloseDays',

  // ✅ SLA defaults (minutes / threshold %)
  'tickets.sla.responseMinutesDefault',
  'tickets.sla.resolutionMinutesDefault',
  'tickets.sla.atRiskThresholdPct',

  // Security
  'security.loginLockout.failures',
  'security.loginLockout.windowMinutes',
])

/** Coerce incoming values into shapes we store (ints for numeric keys). */
function coerce(key: string, v: unknown): unknown {
  const toInt = (x: unknown) =>
    typeof x === 'number'
      ? Math.round(x)
      : typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x))
      ? Math.round(Number(x))
      : x

  switch (key) {
    case 'tickets.autoCloseDays':
    case 'tickets.sla.responseMinutesDefault':
    case 'tickets.sla.resolutionMinutesDefault':
    case 'tickets.sla.atRiskThresholdPct':
    case 'security.loginLockout.failures':
    case 'security.loginLockout.windowMinutes': {
      const n = toInt(v)
      return n
    }
    default:
      return v
  }
}

/** Shallow+JSON equality so objects and primitives are compared sanely */
function equal(a: unknown, b: unknown) {
  const isObj = (x: unknown) => typeof x === 'object' && x !== null
  if (isObj(a) || isObj(b)) return JSON.stringify(a) === JSON.stringify(b)
  return a === b
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  const rows = await db.select().from(settings)
  const out: Record<string, unknown> = {}
  for (const r of rows) {
    // settings.value is JSONB like { value: ... }
    out[r.key] = (r.value as any)?.value ?? r.value
  }
  return out
}

export async function updateSettings(payload: SettingsUpdatePayload, userId: number) {
  // Filter to supported keys and coerce values
  const entries = Object.entries(payload)
    .filter(([k, v]) => SUPPORTED_KEYS.has(k) && v !== undefined)
    .map(([k, v]) => [k, coerce(k, v)] as const)

  if (entries.length === 0) {
    const current = await getAllSettings()
    return { updatedCount: 0, settings: current }
  }

  // Transaction for atomic updates + audit
  const result = await db.transaction(async (tx) => {
    const keys = entries.map(([k]) => k)
    const existing = await tx.select().from(settings).where(inArray(settings.key, keys))
    const existingMap = new Map(existing.map((r) => [r.key, r]))

    let updatedCount = 0

    for (const [key, newVal] of entries) {
      const prev = existingMap.get(key)
      const prevVal = prev ? ((prev.value as any)?.value ?? prev.value) : undefined

      // Skip unchanged to avoid audit noise
      if (prev && equal(prevVal, newVal)) continue

      if (prev) {
        await tx
          .update(settings)
          .set({ value: { value: newVal }, updatedBy: userId, updatedAt: new Date() })
          .where(eq(settings.key, key))
      } else {
        await tx.insert(settings).values({
          key,
          value: { value: newVal } as any,
          updatedBy: userId,
          updatedAt: new Date(),
        })
      }

      await tx.insert(settingsAudit).values({
        key,
        oldValue: prev ? prev.value : null,
        newValue: { value: newVal } as any,
        changedBy: userId,
        // changedAt default handled by DB if defined
      })

      updatedCount++
    }

    const currentRows = await tx.select().from(settings)
    const current: Record<string, unknown> = {}
    for (const r of currentRows) current[r.key] = (r.value as any)?.value ?? r.value

    return { updatedCount, settings: current }
  })

  return result
}
