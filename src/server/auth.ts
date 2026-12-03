import rateLimit from '@fastify/rate-limit'
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Account, ReviewProgress } from '../shared/training.js'
import type { Database } from './database.js'
import { hashPassword, verifyPassword } from './password.js'
import { chunks, userProgress, users } from './schema.js'
import { createSessions } from './sessions.js'

declare module 'fastify' {
  interface FastifyRequest {
    account: Account | null
  }
}

const emailSchema = { type: 'string', format: 'email', maxLength: 254 }
const timeSchema = { type: 'integer', minimum: 0, maximum: 8_640_000_000_000_000 }
const guestProgressSchema = {
  type: 'array',
  maxItems: 1000,
  items: {
    type: 'object',
    required: ['chunkId', 'intervalMs', 'nextReviewAt', 'lastReviewedAt'],
    properties: {
      chunkId: { type: 'string', minLength: 1, maxLength: 100 },
      intervalMs: timeSchema,
      nextReviewAt: timeSchema,
      lastReviewedAt: timeSchema,
    },
  },
}

function authBody(minPassword: number, register = false) {
  return {
    type: 'object',
    required: ['email', 'password'],
    properties: {
      email: emailSchema,
      password: { type: 'string', minLength: minPassword, maxLength: 128 },
      ...(register ? { guestProgress: guestProgressSchema } : {}),
    },
  }
}

export function registerAuth(app: FastifyInstance, db: Database, secureCookies: boolean, clock: () => number, onSessionRevoked: (request: FastifyRequest) => void = () => {}) {
  const { readAccount, issueSession, setSessionCookie, revokeSession } = createSessions(db, secureCookies, clock)
  const accountFields = { id: users.id, email: users.email }

  app.decorateRequest('account', null)
  app.register(async (auth) => {
    await auth.register(rateLimit, { global: false })
    auth.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store') })

    auth.get('/api/auth/session', async (request) => ({ user: await readAccount(request) }))

    auth.post<{ Body: { email: string; password: string; guestProgress?: ReviewProgress[] } }>('/api/auth/register', {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: { body: authBody(15, true) },
    }, async (request, reply) => {
      const { password, guestProgress = [] } = request.body
      const email = request.body.email.toLowerCase()
      const passwordHash = await hashPassword(password)
      const result = await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ email, passwordHash })
          .onConflictDoNothing({ target: users.email }).returning(accountFields)
        if (!user) return null

        const guest = new Map(guestProgress.map(item => [item.chunkId, item]))
        if (guest.size) {
          const known = await tx.select({ id: chunks.id }).from(chunks)
            .where(and(eq(chunks.active, true), inArray(chunks.id, [...guest.keys()])))
          if (known.length) await tx.insert(userProgress).values(
            known.map(({ id }) => ({ ...guest.get(id)!, userId: user.id })),
          )
        }
        return { user, token: await issueSession(tx, user.id, request) }
      })
      if (!result) return reply.code(409).send({ message: 'Account already exists' })
      onSessionRevoked(request)
      return setSessionCookie(reply, result.token).code(201).send({ user: result.user })
    })

    auth.post<{ Body: { email: string; password: string } }>('/api/auth/login', {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { body: authBody(1) },
    }, async (request, reply) => {
      const [record] = await db.select({ ...accountFields, passwordHash: users.passwordHash }).from(users)
        .where(eq(users.email, request.body.email.toLowerCase()))
      const ok = await verifyPassword(request.body.password, record?.passwordHash)
      if (!record || !ok) return reply.code(401).send({ message: 'Invalid credentials' })

      const token = await db.transaction(tx => issueSession(tx, record.id, request))
      onSessionRevoked(request)
      return setSessionCookie(reply, token).send({ user: { id: record.id, email: record.email } })
    })

    auth.post('/api/auth/logout', async (request, reply) => {
      await revokeSession(request, reply)
      onSessionRevoked(request)
      return reply.code(204).send()
    })
  })

  return async (request: FastifyRequest, reply: FastifyReply) => {
    request.account = await readAccount(request)
    if (!request.account) return reply.code(401).send({ message: 'Authentication required' })
  }
}
