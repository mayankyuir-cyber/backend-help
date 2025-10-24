import { z } from 'zod'

export const kbFeedbackInput = z.object({
  articleId: z.number().int().positive(),
  isHelpful: z.boolean(),
  note: z.string().trim().max(500).optional(),
})

export const kbRelatedQuery = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(5),
})

export type KbFeedbackInput = z.infer<typeof kbFeedbackInput>
