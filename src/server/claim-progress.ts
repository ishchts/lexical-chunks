import { openDatabase } from './database.js'
import { claimLegacyProgress } from './sqlite-transfer.js'

const email = process.argv[2]
if (!email) throw new Error('Укажите email: npm run db:claim-progress -- name@example.com')

const { db, close } = await openDatabase()
try {
  console.log(`Записей прогресса скопировано: ${await claimLegacyProgress(db, email)}`)
} finally {
  await close()
}
