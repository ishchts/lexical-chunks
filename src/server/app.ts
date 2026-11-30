import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { registerAuth } from './auth.js'
import type { Database } from './database.js'
import { registerTrainingRoutes } from './training-routes.js'

type AppOptions = {
  clock?: () => number
  secureCookies?: boolean
  trustProxy?: number
  closeDatabase?: () => Promise<void>
}

export function buildApp(db: Database, {
  clock = Date.now, secureCookies = false, trustProxy, closeDatabase,
}: AppOptions = {}) {
  const app = Fastify({ trustProxy: trustProxy ? (_address, hop) => hop < trustProxy : false })
  if (closeDatabase) app.addHook('onClose', closeDatabase)
  app.register(cookie)

  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'POST') return
    const { origin, host } = request.headers
    if (request.headers['sec-fetch-site'] === 'cross-site'
        || (origin && origin !== `${request.protocol}://${host}`)) {
      return reply.code(403).send({ message: 'Cross-origin request denied' })
    }
  })
  app.get('/healthz', () => ({ status: 'ok' }))
  const requireAccount = registerAuth(app, db, secureCookies, clock)
  registerTrainingRoutes(app, db, clock, requireAccount)

  return app
}
