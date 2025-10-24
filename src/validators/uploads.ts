import { z } from 'zod'

export const presignUploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1),
  fileSize: z.number().int().positive().max(Number(process.env.MAX_UPLOAD_SIZE_BYTES ?? 10 * 1024 * 1024)),
  checksum: z.string().optional(), // sha256 hex from client (optional)
})

export const completeUploadSchema = z.object({
  attachmentId: z.number().int().positive(),
  publicId: z.string().min(1),
  resourceType: z.enum(['image', 'video', 'raw', 'auto']).default('auto'),
  version: z.string().optional(),
  secureUrl: z.string().url().optional(),   // not stored, but useful to verify client is honest
  bytes: z.number().int().positive().optional(),
  format: z.string().optional(),            // e.g. 'png', 'pdf'
  originalFilename: z.string().optional(),
})

export const linkAttachmentsSchema = z.object({
  attachmentIds: z.array(z.number().int().positive()).max(10).optional(),
})
