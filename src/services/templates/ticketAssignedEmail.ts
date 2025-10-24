export function ticketAssignedEmail({ appName, ticketNumber, title, url, assigneeName }: {
  appName: string
  ticketNumber: string
  title: string
  url: string
  assigneeName?: string | null
}) {
  const subject = `[${appName}] Ticket ${ticketNumber} assigned to you`
  const text = `Hi${assigneeName ? ' ' + assigneeName : ''},
You've been assigned ticket ${ticketNumber} (“${title}”).
Open: ${url}`
  const html = `
  <div style="font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#0f172a">
    <p>Hi${assigneeName ? ' ' + assigneeName : ''},</p>
    <p>You’ve been assigned ticket <strong>${ticketNumber}</strong> (“${title}”).</p>
    <p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px">Open ticket</a></p>
  </div>`
  return { subject, text, html }
}
