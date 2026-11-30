import { fileURLToPath } from 'node:url'
import { importContent } from './content.js'
import { openDatabase, projectRoot } from './database.js'

const { db, close } = await openDatabase()
try {
  const syncActive = process.argv.includes('--sync-active')
  const count = await importContent(db, fileURLToPath(new URL('content/', projectRoot)), { syncActive })
  console.log(`Карточек импортировано: ${count}`)
} finally {
  await close()
}
