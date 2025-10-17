import nodemailer from 'nodemailer'

type WelcomePayload = {
  to: string
  name: string
  role: 'admin' | 'agent' | 'user'
  email: string
  password: string
}

let transporter: nodemailer.Transporter | null = null
let isEthereal = false

async function buildTransport() {
  if (transporter) return transporter

  const {
    SMTP_HOST,
    SMTP_PORT,
    SMTP_USER,
    SMTP_PASS,
    SMTP_SECURE, // "true"/"false"
  } = process.env

  if (SMTP_HOST && SMTP_PORT && SMTP_USER && SMTP_PASS) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT),
      secure: String(SMTP_SECURE ?? '') === 'true', // port 465 = true, 587/25 = false
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      // these often help with flaky servers:
      pool: true,
      maxConnections: 3,
      maxMessages: 50,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 30_000,
      tls: {
        // for self-signed dev SMTPs
        rejectUnauthorized: false,
      },
    })
    try {
      await transporter.verify()
      return transporter
    } catch (e) {
      console.warn('[mailer] SMTP verify failed, falling back to Ethereal:', e)
      transporter = null
    }
  }

  // Dev fallback: Ethereal (no real emails; you get a preview URL)
  const test = await nodemailer.createTestAccount()
  transporter = nodemailer.createTransport({
    host: 'smtp.ethereal.email',
    port: 587,
    secure: false,
    auth: { user: test.user, pass: test.pass },
  })
  isEthereal = true
  return transporter
}

/** Send welcome email; never throw. Returns { ok, previewUrl? } */
export async function sendWelcomeEmail(payload: WelcomePayload): Promise<{ ok: boolean; previewUrl?: string }> {
  try {
    const t = await buildTransport()
    const info = await t.sendMail({
      from: process.env.MAIL_FROM ?? 'no-reply@armdesk.local',
      to: payload.to,
      subject: 'Welcome to ArmDesk',
      text:
`Hi ${payload.name},

Your account has been created.

Role: ${payload.role}
Email: ${payload.email}
Password: ${payload.password}

Please sign in and change your password.

— ArmDesk`,
      html:
`<p>Hi <strong>${payload.name}</strong>,</p>
<p>Your account has been created.</p>
<ul>
  <li><b>Role:</b> ${payload.role}</li>
  <li><b>Email:</b> ${payload.email}</li>
  <li><b>Password:</b> ${payload.password}</li>
</ul>
<p>Please sign in and change your password.</p>
<p>— ArmDesk</p>`,
    })

    // nodemailer.getTestMessageUrl may return string | false | null; normalize to string | undefined
    const rawPreview = isEthereal ? nodemailer.getTestMessageUrl(info) ?? undefined : undefined
    const previewUrl = typeof rawPreview === 'string' ? rawPreview : undefined
    return { ok: true, previewUrl }
  } catch (err) {
    console.error('[mailer] sendWelcomeEmail failed:', err)
    return { ok: false }
  }
}
