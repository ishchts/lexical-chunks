import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundledContent, readContent } from './content.js'
import { openDatabase, projectRoot } from './database.js'
import { transferSqlite } from './sqlite-transfer.js'

const source = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('data/lexical-chunks.sqlite', projectRoot))
const backupDir = fileURLToPath(new URL('data/backups/', projectRoot))
const { db, close } = await openDatabase()
try {
  mkdirSync(backupDir, { recursive: true })
  const backup = join(mkdtempSync(join(backupDir, 'before-postgres-')), 'lexical-chunks.sqlite')
  const result = await transferSqlite(db, source, backup, readContent(bundledContent))
  console.log(`Карточек: ${result.cards}, активных: ${result.active}, записей прогресса: ${result.progress}`)
  console.log(`Резервная копия: ${backup}`)
} finally {
  await close()
}
