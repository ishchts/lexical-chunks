import { fileURLToPath } from 'node:url'
import { importContent } from './content.js'
import { openDatabase, projectRoot } from './database.js'

const db = openDatabase()
try {
  const count = importContent(db, fileURLToPath(new URL('content/', projectRoot)))
  console.log(`Карточек импортировано: ${count}`)
} finally {
  db.$client.close()
}
