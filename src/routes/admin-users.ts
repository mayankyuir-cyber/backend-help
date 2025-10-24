// src/routes/admin-users.ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm'
import { requireAuth, requireRole, getUser } from '../middleware/auth.js'
import { db } from '../db/index.js'
import { users } from '../db/schema.js'
import { userAdminAudit } from '../db/schema.admin_audit.js'
import {
  listUsersQuerySchema,
  patchUserBodySchema,
  createUserBodySchema,
} from '../validators/admin-users.js'
import bcrypt from 'bcryptjs'
import { sendUserInviteEmail } from '../services/email.js'
import type { AppBindings } from '../types/hono.js'

export const adminUsersRoute = new Hono<AppBindings>()

// Admin-only guard
adminUsersRoute.use('*', requireAuth, requireRole('admin'))

/** Column helpers to tolerate snake/camel differences */
function cols(u: any) {
  return {
    id:           u.id,
    name:         u.name ?? u.fullName ?? u.full_name,
    email:        u.email,
    role:         u.role,
    isActive:     u.isActive ?? u.is_active ?? u.active,
    createdAt:    u.createdAt ?? u.created_at,
    updatedAt:    u.updatedAt ?? u.updated_at,
  }
}

/** Maps raw row to stable API shape */
function mapUserRow(row: any) {
  return {
    id:        row.id,
    name:      row.name ?? row.fullName ?? row.full_name ?? '',
    email:     row.email ?? '',
    role:      row.role ?? 'user',
    isActive:  row.isActive ?? row.is_active ?? row.active ?? true,
    createdAt: row.createdAt ?? row.created_at ?? null,
    updatedAt: row.updatedAt ?? row.updated_at ?? null,
  }
}

/** util: 5 lowercase letters */
function randomPassword5() {
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  let s = ''
  for (let i = 0; i < 5; i++) s += letters[Math.floor(Math.random() * letters.length)]
  return s
}

/** GET /api/admin/users — list with search/filter/sort/pagination */
adminUsersRoute.get('/', zValidator('query', listUsersQuerySchema), async (c) => {
  const q = c.req.valid('query')
  const u = cols(users as any)

  const filters: any[] = []
  const search: any[] = []

  if (q.search) {
    if (u.name)  search.push(ilike(u.name, `%${q.search}%`))
    if (u.email) search.push(ilike(u.email, `%${q.search}%`))
  }
  if (q.role && u.role) filters.push(eq(u.role, q.role))
  if (q.status && u.isActive) filters.push(eq(u.isActive, q.status === 'active'))

  const whereCombined =
    filters.length && search.length
      ? and(...filters, or(...search))
      : filters.length
        ? and(...filters)
        : search.length
          ? or(...search)
          : undefined

  let orderCol: any = u.id
  switch (q.sort) {
    case 'createdAt': orderCol = u.createdAt ?? u.id; break
    case 'updatedAt': orderCol = u.updatedAt ?? u.id; break
    case 'name':      orderCol = u.name ?? u.id; break
    case 'email':     orderCol = u.email ?? u.id; break
    case 'role':      orderCol = u.role ?? u.id; break
    case 'isActive':  orderCol = u.isActive ?? u.id; break
  }
  const orderBy = q.order === 'asc' ? asc(orderCol) : desc(orderCol)

  const page = q.page
  const limit = q.limit
  const offset = (page - 1) * limit

  const rawRows = await db.select().from(users).where(whereCombined).orderBy(orderBy).limit(limit).offset(offset)
  const countResult = await db.select({ count: sql<number>`count(*)` }).from(users).where(whereCombined)
  const count = countResult[0]?.count ?? 0

  return c.json({
    items: rawRows.map(mapUserRow),
    page,
    limit,
    total: Number(count),
  })
})

/** GET /api/admin/users/:id — single user */
adminUsersRoute.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const u = cols(users as any)
  const row = await db.select().from(users).where(eq(u.id, id)).limit(1)
  if (!row.length) return c.json({ error: 'User not found' }, 404)
  return c.json(mapUserRow(row[0]))
})

/**
 * PATCH /api/admin/users/:id — profile/role/status update with guards & audit
 * Allows role changes; prevents removing/deactivating the last active admin.
 */
adminUsersRoute.patch('/:id', zValidator('json', patchUserBodySchema), async (c) => {
  const id = Number(c.req.param('id'))
  const actor = getUser(c) // { id, role }
  const u = cols(users as any)
  const body = c.req.valid('json')

  const currentRows = await db.select().from(users).where(eq(u.id, id)).limit(1)
  if (!currentRows.length) return c.json({ error: 'User not found' }, 404)

  const cur = mapUserRow(currentRows[0])
  const nextRole = body.role ?? cur.role

  let normalizedIsActive: boolean | undefined = body.isActive
  if (normalizedIsActive === undefined && body.status !== undefined) {
    normalizedIsActive = body.status === 'active'
  }

  const touchingRole   = body.role !== undefined && body.role !== cur.role
  const touchingActive = normalizedIsActive !== undefined && normalizedIsActive !== cur.isActive

  // Guard: cannot remove admin role from the last active admin
  if (touchingRole && cur.role === 'admin' && body.role !== 'admin') {
    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(u.role, 'admin'), eq(u.isActive, true), sql`${u.id} <> ${id}`))
    const otherAdmins = countResult[0]?.count ?? 0
    if (Number(otherAdmins) === 0) {
      return c.json({ error: 'Cannot remove admin role from the only active admin.' }, 400)
    }
  }

  // Guard: cannot deactivate the last active admin
  if (touchingActive && normalizedIsActive === false && cur.role === 'admin') {
    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(u.role, 'admin'), eq(u.isActive, true), sql`${u.id} <> ${id}`))
    const otherAdmins = countResult[0]?.count ?? 0
    if (Number(otherAdmins) === 0) {
      return c.json({ error: 'Cannot deactivate the only active admin.' }, 400)
    }
  }

  // (Optional) prevent self-demotion if you are the last active admin
  if (id === actor.id && touchingRole && cur.role === 'admin' && body.role !== 'admin') {
    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(u.role, 'admin'), eq(u.isActive, true), sql`${u.id} <> ${id}`))
    const otherAdmins = countResult[0]?.count ?? 0
    if (Number(otherAdmins) === 0) {
      return c.json({ error: 'You cannot demote yourself; there is no other active admin.' }, 400)
    }
  }

  // (Optional) prevent self-deactivation
  if (id === actor.id && touchingActive && normalizedIsActive === false) {
    return c.json({ error: 'You cannot deactivate your own account.' }, 400)
  }

  // Build patch set
  const patch: Record<string, unknown> = {}
  if (body.name !== undefined && body.name !== cur.name) {
    if ((users as any).name) patch['name'] = String(body.name).trim()
    else patch['full_name'] = String(body.name).trim()
  }
  if (body.email !== undefined && body.email !== cur.email) {
    patch['email'] = String(body.email).trim().toLowerCase()
  }
  if (body.role !== undefined && body.role !== cur.role) {
    patch['role'] = body.role // ✅ apply role change
  }
  if (normalizedIsActive !== undefined && normalizedIsActive !== cur.isActive) {
    if ((users as any).isActive) patch['isActive'] = normalizedIsActive
    else if ((users as any).is_active) patch['is_active'] = normalizedIsActive
    else if ((users as any).active)    patch['active'] = normalizedIsActive
  }
  if ((users as any).updatedAt)       patch['updatedAt'] = new Date()
  else if ((users as any).updated_at) patch['updated_at'] = new Date()

  const realChanges = Object.keys(patch).filter((k) => k !== 'updatedAt' && k !== 'updated_at')
  if (realChanges.length === 0) {
    const fresh = await db.select().from(users).where(eq(u.id, id)).limit(1)
    return c.json(mapUserRow(fresh[0]))
  }

  // Update then audit
  await db.update(users).set(patch).where(eq(u.id, id))

  const audits: { action: 'role_changed' | 'status_changed' | 'updated'; oldValue?: unknown; newValue?: unknown }[] = []
  if ('role' in patch) {
    audits.push({ action: 'role_changed', oldValue: { role: cur.role }, newValue: { role: patch.role } })
  }
  if ('isActive' in patch || 'is_active' in patch || 'active' in patch) {
    audits.push({ action: 'status_changed', oldValue: { isActive: cur.isActive }, newValue: { isActive: normalizedIsActive } })
  }
  if ('name' in patch || 'full_name' in patch || 'email' in patch) {
    const changed: Record<string, unknown> = {}
    if ('name' in patch || 'full_name' in patch) changed.name = body.name
    if ('email' in patch) changed.email = body.email
    audits.push({ action: 'updated', oldValue: { name: cur.name, email: cur.email }, newValue: changed })
  }

  for (const a of audits) {
    try {
      await db.insert(userAdminAudit).values({
        targetUserId: id,
        action: a.action,
        oldValue: a.oldValue as any,
        newValue: a.newValue as any,
        changedBy: actor.id,
      })
    } catch (auditErr) {
      console.warn('[admin-users] audit insert failed (non-fatal):', auditErr)
    }
  }

  const fresh = await db.select().from(users).where(eq(u.id, id)).limit(1)
  return c.json(mapUserRow(fresh[0]))
})

/** GET /api/admin/users/:id/audit — last N audit events */
adminUsersRoute.get('/:id/audit', async (c) => {
  const id = Number(c.req.param('id'))
  const url = new URL(c.req.url)
  let limit = Number(url.searchParams.get('limit') ?? '50')
  if (!Number.isFinite(limit) || limit <= 0) limit = 50
  if (limit > 200) limit = 200

  try {
    const rows = await db
      .select()
      .from(userAdminAudit)
      .where(eq(userAdminAudit.targetUserId, id))
      .orderBy(desc(userAdminAudit.changedAt))
      .limit(limit)
    return c.json({ items: rows })
  } catch (e: any) {
    const code = e?.code || e?.sourceError?.code
    if (code === '42P01' || String(e?.message || '').includes('does not exist')) {
      return c.json({ items: [] })
    }
    throw e
  }
})

/**
 * POST /api/admin/users — create + invite
 * Accepts role (admin/agent/user). Uses DB default if not provided.
 */
// CREATE (robust parser + role support)
adminUsersRoute.post('/', async (c) => {
  const actor = c.get('user')
  if (!actor?.id) return c.json({ error: 'Unauthorized' }, 401)

  const contentType = (c.req.header('content-type') || '').toLowerCase()

  // ---- read raw text once (neon-http safe) ----
  let rawText = ''
  try { rawText = await c.req.text().catch(() => '') } catch { rawText = '' }

  // ---- parse body (raw JSON or form-like) ----
  async function parseSmartBody(): Promise<Record<string, any>> {
    const ct = contentType
    if (ct.includes('application/json')) {
      try {
        const j = await c.req.json()
        if (j && typeof j === 'object') return j
      } catch {}
    }
    if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
      try {
        const fd = await c.req.formData()
        const out: Record<string, any> = {}
        for (const [k, v] of fd.entries()) {
          if (typeof v === 'string') out[k] = v
        }
        return out
      } catch {}
    }
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText)
        if (parsed && typeof parsed === 'object') return parsed
      } catch {}
    }
    return {}
  }

  // ---- unwrap common wrappers (json/body/data/payload) ----
  function tryUnwrap(obj: Record<string, any>): Record<string, any> {
    if (!obj || typeof obj !== 'object') return obj
    const wrappers = ['json', 'body', 'data', 'payload']
    for (const k of wrappers) {
      if (k in obj && obj[k] != null) {
        const v = obj[k]
        if (typeof v === 'string') {
          try {
            const parsed = JSON.parse(v)
            if (parsed && typeof parsed === 'object') return parsed
          } catch {}
        }
        if (typeof v === 'object') return v as Record<string, any>
      }
    }
    if ('json' in obj && typeof (obj as any).json === 'object' && 'json' in (obj as any).json) {
      return tryUnwrap((obj as any).json)
    }
    return obj
  }

  const raw = await parseSmartBody()
  const bodyUnwrapped = tryUnwrap(raw)

  // ---- validate with Zod (role allowed) ----
  const parsed = createUserBodySchema.safeParse(bodyUnwrapped)
  if (!parsed.success) {
    return c.json(parsed.error.issues, 400)
  }

  const body = parsed.data // { name, email, role?, sendInvite? }
  const name = (body.name ?? '').trim()
  const email = (body.email ?? '').trim().toLowerCase()
  const role = body.role ?? 'user'
  const sendInvite = body.sendInvite !== false

  if (!name || !email) {
    return c.json({ error: 'Name and email are required.' }, 400)
  }

  // case-insensitive duplicate check
  const dup = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`LOWER(${users.email}) = ${email}`)
    .limit(1)
  if (dup.length) return c.json({ error: 'Email already in use' }, 400)

  // generate temp password & hash
  const temp = (() => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'
    let s = ''
    for (let i = 0; i < 5; i++) s += letters[Math.floor(Math.random() * letters.length)]
    return s
  })()
  const hash = await bcrypt.hash(temp, 10)

  try {
    const insertResult = await db
      .insert(users)
      .values({
        name,
        email,
        role,                 // ✅ role set on create
        isActive: true,
        passwordHash: hash,
        updatedAt: new Date(),
      })
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })

    const inserted = insertResult[0]
    if (!inserted) {
      return c.json({ error: 'Failed to create user' }, 500)
    }

    // audit (non-fatal)
    try {
      await db.insert(userAdminAudit).values({
        targetUserId: inserted.id,
        action: 'updated',
        oldValue: null,
        newValue: { created: true, role },
        changedBy: actor.id,
      })
    } catch (auditErr) {
      console.warn('[admin-users] audit insert failed (non-fatal):', auditErr)
    }

    // send invite (non-fatal)
    if (sendInvite) {
      try {
        const emailRes = await sendUserInviteEmail({
          to: inserted.email!,
          name: inserted.name || inserted.email!,
          tempPassword: temp,
        })
        c.header('X-Invite-Provider', emailRes.provider ?? 'none')
        c.header('X-Invite-Sent', emailRes.ok ? '1' : '0')
        if (!emailRes.ok) {
          return c.json({ ...inserted, meta: { inviteSent: false, provider: emailRes.provider } }, 201)
        }
      } catch (e) {
        console.warn('[admin-users] sendUserInviteEmail failed', e)
        c.header('X-Invite-Sent', '0')
      }
    }

    return c.json(inserted, 201)
  } catch (err: any) {
    const msg = String(err?.message || err?.sourceError?.message || '')
    const code = err?.code || err?.sourceError?.code
    if (String(code) === '23505' || msg.toLowerCase().includes('unique') || msg.toLowerCase().includes('duplicate key')) {
      return c.json({ error: 'Email already in use' }, 400)
    }
    console.error('[admin-users] create error', err)
    return c.json({ error: 'Failed to create user' }, 500)
  }
})

/** POST /api/admin/users/:id/resend-invite — NON-TRANSACTIONAL */
adminUsersRoute.post('/:id/resend-invite', async (c) => {
  const id = Number(c.req.param('id'))
  const actor = getUser(c)
  if (!actor?.id) return c.json({ error: 'Unauthorized' }, 401)

  const [u] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1)

  if (!u) return c.json({ error: 'User not found' }, 404)

  const temp = randomPassword5()
  const hash = await bcrypt.hash(temp, 10)

  await db.update(users).set({ passwordHash: hash, updatedAt: new Date() }).where(eq(users.id, id))

  try {
    await db.insert(userAdminAudit).values({
      targetUserId: id,
      action: 'updated',
      oldValue: null,
      newValue: { resendInvite: true },
      changedBy: actor.id,
    })
  } catch (auditErr) {
    console.warn('[admin-users] resend-invite audit insert failed (non-fatal):', auditErr)
  }

  try {
    const emailRes = await sendUserInviteEmail({
      to: u.email!,
      name: u.name || u.email!,
      tempPassword: temp,
    })
    c.header('X-Invite-Provider', emailRes.provider ?? 'none')
    c.header('X-Invite-Sent', emailRes.ok ? '1' : '0')
    return c.json({ ok: true, inviteSent: emailRes.ok, provider: emailRes.provider })
  } catch (emailErr) {
    console.warn('[admin-users] sendUserInviteEmail failed:', emailErr)
    c.header('X-Invite-Sent', '0')
    return c.json({ ok: true, inviteSent: false, error: 'Failed to send email but password was reset' })
  }
})

export default adminUsersRoute