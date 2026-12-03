import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { registerAuth } from './auth.js'
import type { Database } from './database.js'
import { registerTrainingRoutes } from './training-routes.js'
import { registerCalls, type CallsOptions } from './call-routes.js'

type AppOptions = {
  clock?: () => number
  secureCookies?: boolean
  trustProxy?: number
  closeDatabase?: () => Promise<void>
  calls?: CallsOptions
}

export function buildApp(db: Database, {
  clock = Date.now, secureCookies = false, trustProxy, closeDatabase, calls,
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
  let revokeCalls = (_request: import('fastify').FastifyRequest) => {}
  const requireAccount = registerAuth(app, db, secureCookies, clock, request => revokeCalls(request))
  const communication = registerCalls(app, db, secureCookies, clock, requireAccount, calls)
  revokeCalls = communication.revoke
  registerTrainingRoutes(app, db, clock, requireAccount)

  return app
}
