import { v2 as cloudinary } from 'cloudinary'

const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME!
const API_KEY = process.env.CLOUDINARY_API_KEY!
const API_SECRET = process.env.CLOUDINARY_API_SECRET!

const DEFAULT_FOLDER = process.env.CLOUDINARY_UPLOAD_FOLDER || 'helpdesk/uploads'
const DELIVERY_TYPE = (process.env.CLOUDINARY_DELIVERY_TYPE || 'authenticated') as 'authenticated'|'upload'|'private'
const UPLOAD_TTL = Number(process.env.CLOUDINARY_UPLOAD_TTL_SECONDS || 300)

let configured = false
function ensureConfigured() {
  if (!configured) {
    if (!CLOUD_NAME || !API_KEY || !API_SECRET) {
      throw new Error('Cloudinary not configured. Set CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET')
    }
    cloudinary.config({
      cloud_name: CLOUD_NAME,
      api_key: API_KEY,
      api_secret: API_SECRET,
      secure: true,
    })
    configured = true
  }
}

export function getUploadEndpoint(resourceType: 'image'|'video'|'raw'|'auto' = 'auto') {
  return `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/${resourceType}/upload`
}

/**
 * Generates a signed payload for direct-from-browser uploads.
 * Client will POST FormData to Cloudinary:
 *  - file (Blob)
 *  - api_key, timestamp, signature, folder, resource_type(optional), type (delivery type)
 */
export function signUpload({
  folder = DEFAULT_FOLDER,
  resourceType = 'auto',
  type = DELIVERY_TYPE,
  extra = {},
}: {
  folder?: string
  resourceType?: 'image'|'video'|'raw'|'auto'
  type?: 'authenticated'|'upload'|'private'
  extra?: Record<string, any>
}) {
  ensureConfigured()
  const timestamp = Math.floor(Date.now() / 1000)
  const paramsToSign: Record<string, any> = {
    folder,
    timestamp,
    type,               // delivery type (controls access mode)
    ...extra,           // you can pass eager transforms, etc.
  }
  const signature = cloudinary.utils.api_sign_request(paramsToSign, API_SECRET)
  return {
    cloudName: CLOUD_NAME,
    apiKey: API_KEY,
    timestamp,
    signature,
    folder,
    type,
    resourceType,
    expiresIn: UPLOAD_TTL,
    uploadUrl: getUploadEndpoint(resourceType),
    params: paramsToSign,
  }
}

/**
 * Generates a short-lived signed delivery URL for 'authenticated' resources.
 * Set expires_at for a future epoch (seconds).
 */
export function signedDeliveryUrl({
  publicId,
  resourceType = 'image',
  type = DELIVERY_TYPE,
  expiresInSec = 300,
  transform,
}: {
  publicId: string
  resourceType?: 'image'|'video'|'raw'|'auto'
  type?: 'authenticated'|'upload'|'private'
  expiresInSec?: number
  transform?: string // optional transformation string (e.g., 'f_auto,q_auto')
}) {
  ensureConfigured()
  const expires_at = Math.floor(Date.now() / 1000) + expiresInSec
  // Use SDK url builder with sign_url + expires_at
  const url = cloudinary.url(publicId, {
    secure: true,
    resource_type: resourceType === 'auto' ? 'image' : resourceType, // cloudinary requires a concrete type for url()
    sign_url: true,
    type,
    transformation: transform ? [{ raw_transformation: transform }] : undefined,
    expires_at,
  })
  return { url, expiresAt: expires_at }
}
