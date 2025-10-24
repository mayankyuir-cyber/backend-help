// src/db/index.ts
import 'dotenv/config'                           // 👈 load .env early
import { drizzle } from 'drizzle-orm/neon-http'     // use your actual adapter
import { neon } from '@neondatabase/serverless'
import * as schema from './schema.js'

const DATABASE_URL = process.env.DATABASE_URL!
const sql = neon(DATABASE_URL)

export const db = drizzle(sql, { schema })          // attach schema => db.query.* available
export type DB = typeof db
