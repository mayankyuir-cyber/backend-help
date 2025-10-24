export function resetPasswordEmailTemplate({
  appName,
  resetUrl,
  expiresMinutes,
}: {
  appName: string
  resetUrl: string
  expiresMinutes: number
}) {
  const text = `You requested a password reset for ${appName}.
Click the link below to reset your password. This link expires in ${expiresMinutes} minutes.
${resetUrl}`

  const html = `
  <div style="font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#0f172a">
    <h2 style="margin:0 0 12px 0;">Reset your password</h2>
    <p>You requested a password reset for <strong>${appName}</strong>.</p>
    <p>This link will expire in <strong>${expiresMinutes} minutes</strong>.</p>
    <p>
      <a href="${resetUrl}" style="display:inline-block;padding:10px 16px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px;">Reset Password</a>
    </p>
    <p>If the button doesn't work, paste this URL into your browser:</p>
    <p style="word-break:break-all;"><a href="${resetUrl}">${resetUrl}</a></p>
    <hr style="margin:24px 0;">
    <p>If you did not request this, you can safely ignore this email.</p>
  </div>`
  return { html, text }
}
