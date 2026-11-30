import { bundledContent, importContent } from './content.js'
import { openDatabase } from './database.js'

const { db, close } = await openDatabase()
try {
  const syncActive = process.argv.includes('--sync-active')
  const count = await importContent(db, bundledContent, { syncActive })
  console.log(`Карточек импортировано: ${count}`)
} finally {
  await close()
}
