export function ticketStatusEmail({ appName, ticketNumber, title, url, oldStatus, newStatus }: {
  appName: string
  ticketNumber: string
  title: string
  url: string
  oldStatus: string
  newStatus: string
}) {
  const subject = `[${appName}] ${ticketNumber} status: ${oldStatus} → ${newStatus}`
  const text = `Ticket ${ticketNumber} (“${title}”) changed status: ${oldStatus} → ${newStatus}.
Open: ${url}`
  const html = `
  <div style="font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#0f172a">
    <p>Ticket <strong>${ticketNumber}</strong> (“${title}”) changed status:</p>
    <p><strong>${oldStatus}</strong> → <strong>${newStatus}</strong></p>
    <p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px">Open ticket</a></p>
  </div>`
  return { subject, text, html }
}
