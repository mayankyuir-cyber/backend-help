// services/email.ts (replace your existing sendUserInviteEmail & renderInvite implementation)

type InvitePayload = { to: string; name: string; tempPassword: string }

const FROM = process.env.EMAIL_FROM || 'no-reply@example.com'
const RESEND_KEY = process.env.RESEND_API_KEY
const SMTP_HOST = process.env.SMTP_HOST
const SMTP_PORT = process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined
const SMTP_USER = process.env.SMTP_USER
const SMTP_PASS = process.env.SMTP_PASS
const APP_NAME = process.env.APP_NAME ?? 'ArmDesk'
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'https://app.example.com'

// small html-escape helper
function escapeHtml(s: string) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Render an attractive HTML invite + plain-text fallback
function renderInvite({ name, tempPassword }: { name: string; tempPassword: string }) {
  const safeName = escapeHtml(name || '')
  const safeTemp = escapeHtml(tempPassword || '')
  const signInUrl = `${FRONTEND_URL.replace(/\/$/, '')}/login`
  const subject = `Welcome to ${APP_NAME} — your account is ready`

  // Inline CSS for email clients (kept simple & widely compatible)
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
</head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
    <tr>
      <td align="center" style="padding:24px 12px;">
        <table width="680" style="max-width:680px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 6px 18px rgba(15,23,42,0.08);" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td style="padding:20px 28px;background:linear-gradient(90deg,#4f46e5,#06b6d4);color:#fff;">
              <h1 style="margin:0;font-size:20px;font-weight:600;">${escapeHtml(APP_NAME)}</h1>
            </td>
          </tr>

          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px 0;font-size:16px;">Hi ${safeName || 'there'},</p>
              <p style="margin:0 0 18px 0;font-size:15px;line-height:1.5;color:#475569;">
                Welcome to <strong>${escapeHtml(APP_NAME)}</strong> — we're glad you're here. An administrator created an account for you so you can start using the help desk to create and track tickets, find knowledge base articles, and collaborate with your team.
              </p>

              <div style="margin:18px 0;padding:16px;border-radius:8px;background:#f8fafc;border:1px solid #eef2ff;">
                <p style="margin:0 0 8px 0;font-size:13px;color:#0f172a;"><strong>Your temporary password</strong></p>
                <p style="margin:0;font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, 'Roboto Mono', 'Courier New', monospace; font-size:14px; background:#fff;padding:8px;border-radius:6px;display:inline-block;border:1px solid #e6eef8;">${safeTemp}</p>
                <p style="margin:8px 0 0 0;font-size:12px;color:#64748b;">Please sign in and change your password immediately.</p>
              </div>

              <p style="margin:18px 0 20px 0;">
                <a href="${signInUrl}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#0f172a;color:#fff;text-decoration:none;font-weight:600;">Sign in to ${escapeHtml(APP_NAME)}</a>
              </p>

              <hr style="border:none;border-top:1px solid #eef2f7;margin:18px 0;" />

              <p style="margin:0;font-size:13px;color:#475569;line-height:1.4;">
                If you didn't expect this email or believe it was sent in error, please contact your administrator. For tips on staying secure, pick a strong password and enable 2FA if available.
              </p>

              <p style="margin:18px 0 0 0;font-size:13px;color:#94a3b8;">Thanks,<br/>The ${escapeHtml(APP_NAME)} team</p>
            </td>
          </tr>

          <tr>
            <td style="padding:14px 20px;background:#f8fafc;text-align:center;font-size:12px;color:#94a3b8;">
              <div>${escapeHtml(APP_NAME)}</div>
              <div style="margin-top:6px;">${escapeHtml(FRONTEND_URL)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  // Plain-text fallback
  const text = [
    `Welcome to ${APP_NAME}`,
    ``,
    `Hi ${name || 'there'},`,
    ``,
    `An administrator created an account for you on ${APP_NAME}.`,
    ``,
    `Temporary password: ${tempPassword}`,
    ``,
    `Sign in: ${signInUrl}`,
    ``,
    `Please sign in and change your password immediately.`,
    ``,
    `If you didn't expect this, please contact your administrator.`,
    ``,
    `— The ${APP_NAME} team`,
  ].join('\n')

  return { subject, html, text }
}

export async function sendUserInviteEmail({ to, name, tempPassword }: InvitePayload) {
  // Prefer Resend if available
  if (RESEND_KEY) {
    const payload = renderInvite({ name, tempPassword })
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${RESEND_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: FROM,
          to,
          subject: payload.subject,
          html: payload.html,
          // Resend accepts text too — include fallback
          text: payload.text,
        }),
      })
      if (!resp.ok) {
        const text = await resp.text()
        console.error('Resend error:', text)
        return { ok: false, provider: 'resend', error: text }
      }
      return { ok: true, provider: 'resend' }
    } catch (err: any) {
      console.error('Resend exception:', err)
      return { ok: false, provider: 'resend', error: String(err?.message || err) }
    }
  }

  // Fallback to SMTP if provided
  if (SMTP_HOST && SMTP_PORT && SMTP_USER && SMTP_PASS) {
    const nodemailer = (await import('nodemailer')).default
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    })
    const payload = renderInvite({ name, tempPassword })
    try {
      await transporter.sendMail({
        from: FROM,
        to,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      })
      return { ok: true, provider: 'smtp' }
    } catch (err: any) {
      console.error('SMTP send error:', err)
      return { ok: false, provider: 'smtp', error: String(err?.message || err) }
    }
  }

  // Nothing configured — log and continue (user will still be created)
  console.warn('Email not sent: no provider configured (RESEND_API_KEY or SMTP_*)')
  return { ok: false, provider: 'none', error: 'no_provider' }
}
import nodemailer from 'nodemailer'

const ENV = {
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS,
  EMAIL_FROM: process.env.EMAIL_FROM || 'no-reply@example.com',
  NODE_ENV: process.env.NODE_ENV,
}

let transporter: nodemailer.Transporter | null = null

function getTransporter() {
  if (transporter) return transporter
  if (ENV.SMTP_HOST && ENV.SMTP_PORT && ENV.SMTP_USER && ENV.SMTP_PASS) {
    transporter = nodemailer.createTransport({
      host: ENV.SMTP_HOST,
      port: ENV.SMTP_PORT,
      secure: ENV.SMTP_PORT === 465,
      auth: { user: ENV.SMTP_USER, pass: ENV.SMTP_PASS },
    })
  } else {
    // Dev fallback: log to console
    transporter = nodemailer.createTransport({ jsonTransport: true })
  }
  return transporter
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
}: {
  to: string
  subject: string
  html: string
  text?: string
}) {
  const t = getTransporter()
  const info = await t.sendMail({
    from: ENV.EMAIL_FROM,
    to,
    subject,
    html,
    text,
  })
  if (ENV.NODE_ENV !== 'production') {
    // Console log preview in dev/jsonTransport
    console.info('[email:dev-preview]', JSON.stringify(info, null, 2))
  }
}
