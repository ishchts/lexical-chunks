import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { buildApp } from './app.js'
import { openDatabase, projectRoot } from './database.js'

const app = buildApp(openDatabase())
if (process.argv.includes('--serve-web')) {
  app.register(fastifyStatic, {
    root: fileURLToPath(new URL('dist/web/', projectRoot)),
  })
}

try {
  const address = await app.listen({ host: '127.0.0.1', port: 3000 })
  console.log(`Lexical Chunks: ${address}`)
} catch (error) {
  await app.close()
  throw error
}

async function close() {
  try {
    await app.close()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}

process.once('SIGINT', close)
process.once('SIGTERM', close)
