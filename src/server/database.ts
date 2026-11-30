import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Sqlite from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'

export const projectRoot = new URL('../../', import.meta.url)
const defaultFile = fileURLToPath(new URL('data/lexical-chunks.sqlite', projectRoot))
const migrationsFolder = fileURLToPath(new URL('drizzle/', projectRoot))

export type Database = ReturnType<typeof openDatabase>

export function openDatabase(file = defaultFile) {
  mkdirSync(dirname(file), { recursive: true })
  const sqlite = new Sqlite(file)
  try {
    sqlite.pragma('foreign_keys = ON')
    sqlite.pragma('journal_mode = WAL')
    const db = drizzle(sqlite)
    migrate(db, { migrationsFolder })
    return db
  } catch (error) {
    sqlite.close()
    throw error
  }
}
