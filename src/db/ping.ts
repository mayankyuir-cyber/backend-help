import { db } from './index.js'
async function main() {
  await db.execute('select 1')
  console.log('✅ DB connection OK')
}
main().catch((e) => { console.error(e); process.exit(1) })
