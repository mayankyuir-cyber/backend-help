// src/validators/settings.ts
import { z } from 'zod'

export const allowedSettingsSchema = z.object({
  // General
  'app.name': z.string().min(1).max(60).optional(),

  // Localization
  'locale.default': z.string().min(2).max(10).optional(),     // e.g. en-IN
  'timezone.default': z.string().min(2).max(40).optional(),   // e.g. Asia/Kolkata

  // Tickets
  'tickets.defaultPriority': z.enum(['low','medium','high','urgent']).optional(),
  'tickets.autoCloseDays': z.number().int().min(0).max(365).optional(),
    // ✅ SLA defaults (minutes)

  'tickets.sla.responseMinutesDefault': z.number().int().min(0).max(7*24*60).optional(),
  'tickets.sla.resolutionMinutesDefault': z.number().int().min(0).max(30*24*60).optional(),
  // When remaining time drops below this %, show “At risk”
  'tickets.sla.atRiskThresholdPct': z.number().int().min(0).max(100).optional(),
  // Security
  'security.loginLockout.failures': z.number().int().min(1).max(20).optional(),
  'security.loginLockout.windowMinutes': z.number().int().min(1).max(240).optional(),
})

// PATCH body can contain a subset of allowed keys
export const updateSettingsBodySchema = allowedSettingsSchema


export type SettingsUpdatePayload = z.infer<typeof updateSettingsBodySchema>
