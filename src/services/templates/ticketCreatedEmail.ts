export function ticketCreatedEmail({ appName, ticketNumber, title, url, creatorName }: {
  appName: string
  ticketNumber: string
  title: string
  url: string
  creatorName?: string | null
}) {
  const subject = `[${appName}] Ticket ${ticketNumber} created`
  const text = `Hi${creatorName ? ' ' + creatorName : ''},
Your ticket ${ticketNumber} (“${title}”) was created.
View it: ${url}`
  const html = `
  <div style="font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#0f172a">
    <p>Hi${creatorName ? ' ' + creatorName : ''},</p>
    <p>Your ticket <strong>${ticketNumber}</strong> (“${title}”) was created.</p>
    <p><a href="${url}" style="display:inline-block;padding:10px 16px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px">View ticket</a></p>
  </div>`
  return { subject, text, html }
}
