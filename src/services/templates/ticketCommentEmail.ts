export function ticketCommentEmail({ appName, ticketNumber, title, url, commenterName, snippet }: {
  appName: string
  ticketNumber: string
  title: string
  url: string
  commenterName?: string | null
  snippet?: string
}) {
  const subject = `[${appName}] New comment on ${ticketNumber}`
  const text = `New comment by ${commenterName ?? 'an agent'} on ${ticketNumber} (“${title}”):
${snippet ?? ''}

Open: ${url}`
  const html = `
  <div style="font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#0f172a">
    <p>New comment by <strong>${commenterName ?? 'an agent'}</strong> on <strong>${ticketNumber}</strong> (“${title}”).</p>
    ${snippet ? `<blockquote style="margin:8px 0;padding-left:10px;border-left:3px solid #e2e8f0;color:#334155">${snippet}</blockquote>` : ''}
    <p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px">Open ticket</a></p>
  </div>`
  return { subject, text, html }
}
