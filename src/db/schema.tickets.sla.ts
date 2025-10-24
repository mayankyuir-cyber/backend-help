// // back/src/db/schema.tickets.sla.ts  (or merge into your tickets schema file)
// import { pgEnum, timestamp, index } from 'drizzle-orm/pg-core'
// import { tickets } from './schema.tickets.js' // your existing tickets table builder

// export const slaStatusEnum = pgEnum('sla_status', [
//   'on_time',
//   'at_risk',
//   'breached_response',
//   'breached_resolution',
// ])

// declare module './schema.js' {
//   interface TicketsExtras {
//     slaResponseDueAt: Date | null
//     slaResolutionDueAt: Date | null
//     slaStatus: 'on_time' | 'at_risk' | 'breached_response' | 'breached_resolution' | null
//   }
// }

// tickets.addColumns?.({
//   // If your schema file doesn’t support addColumns, instead edit tickets table directly there.
//   slaResponseDueAt: timestamp('sla_response_due_at', { withTimezone: false }).default(null),
//   slaResolutionDueAt: timestamp('sla_resolution_due_at', { withTimezone: false }).default(null),
//   slaStatus: slaStatusEnum('sla_status').default('on_time'),
// })

// // Create indexes in your migration (shown below)
