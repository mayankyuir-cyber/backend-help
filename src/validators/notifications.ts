import { z } from 'zod'

export const updateMyNotificationPrefsSchema = z.object({
  onTicketCreated: z.boolean().optional(),
  onTicketAssigned: z.boolean().optional(),
  onTicketComment: z.boolean().optional(),
  onTicketStatusChanged: z.boolean().optional(),
  // digestDaily: z.boolean().optional(),
})

export type UpdateMyNotificationPrefs = z.infer<typeof updateMyNotificationPrefsSchema>
