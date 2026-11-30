import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { Pool } from 'pg'

export const projectRoot = new URL('../../', import.meta.url)
export const migrationsFolder = fileURLToPath(new URL('drizzle/postgres/', projectRoot))

export type Database = PgDatabase<PgQueryResultHKT>

export function requireDatabaseUrl(value = process.env.DATABASE_URL) {
  if (!value || !/^postgres(?:ql)?:\/\//.test(value)) {
    throw new Error('Укажите DATABASE_URL в формате postgresql://…')
  }
  return value
}

export async function openDatabase(connectionString = requireDatabaseUrl()) {
  const pool = new Pool({ connectionString, max: 3, connectionTimeoutMillis: 15_000, enableChannelBinding: true })
  pool.on('error', () => console.error('Ошибка фонового соединения с PostgreSQL'))
  try {
    const db = drizzle(pool)
    await migrate(db, { migrationsFolder })
    return { db, close: () => pool.end() }
  } catch (error) {
    await pool.end()
    throw error
  }
}
