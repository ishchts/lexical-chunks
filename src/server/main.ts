import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { buildApp } from './app.js'
import { seedContent } from './content.js'
import { openDatabase, projectRoot } from './database.js'
import { MeteredIce } from './call-ice.js'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT ?? 3000)
const onRender = process.env.RENDER === 'true'
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT должен быть целым числом от 1 до 65535')
}

const { db, close: closeDatabase } = await openDatabase()
const callsEnabled = process.env.CALLS_ENABLED === 'true' && process.env.METERED_FREE_PLAN_CONFIRMED === 'true'
  && !!process.env.METERED_DOMAIN && !!process.env.METERED_SECRET_KEY
const metered = callsEnabled ? new MeteredIce({ domain: process.env.METERED_DOMAIN!, secretKey: process.env.METERED_SECRET_KEY! }) : undefined
const app = buildApp(db, {
  secureCookies: onRender || host !== '127.0.0.1',
  trustProxy: onRender ? 1 : undefined,
  closeDatabase,
  calls: { enabled: callsEnabled, ice: () => metered!.configuration(), start: () => metered?.start(), close: () => metered?.close() },
})
if (process.argv.includes('--serve-web')) {
  app.register(fastifyStatic, {
    root: fileURLToPath(new URL('dist/web/', projectRoot)),
  })
  for (const page of ['/login', '/register']) {
    app.get(page, (_request, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'))
  }
}

try {
  if (process.argv.includes('--seed-content')) {
    const seeded = await seedContent(db)
    if (seeded > 0) console.log(`Стартовых карточек добавлено: ${seeded}`)
  }
  const address = await app.listen({ host, port })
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
