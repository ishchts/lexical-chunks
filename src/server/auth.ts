import { createHash, randomBytes } from 'node:crypto'
import rateLimit from '@fastify/rate-limit'
import { and, eq, gt, inArray, lte } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Account, ReviewProgress } from '../shared/training.js'
import type { Database } from './database.js'
import { hashPassword, verifyPassword } from './password.js'
import { chunks, sessions, userProgress, users } from './schema.js'

declare module 'fastify' {
  interface FastifyRequest {
    account: Account | null
  }
}

const sessionLifetime = 30 * 86_400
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

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function registerAuth(app: FastifyInstance, db: Database, secureCookies: boolean, clock: () => number) {
  const cookieName = secureCookies ? '__Host-lexical-session' : 'lexical-session'
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'lax' as const, path: '/' }
  const accountFields = { id: users.id, email: users.email }

  function sessionHash(request: FastifyRequest) {
    const token = request.cookies[cookieName]
    return token && /^[a-zA-Z0-9_-]{43}$/.test(token) ? tokenHash(token) : null
  }

  async function getAccount(request: FastifyRequest) {
    const hash = sessionHash(request)
    if (!hash) return null
    const [account] = await db.select(accountFields).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hash), gt(sessions.expiresAt, clock())))
    return account ?? null
  }

  async function createSession(tx: Pick<Database, 'insert' | 'delete'>, userId: string, oldHash: string | null) {
    const now = clock()
    await tx.delete(sessions).where(lte(sessions.expiresAt, now))
    if (oldHash) await tx.delete(sessions).where(eq(sessions.tokenHash, oldHash))
    const token = randomBytes(32).toString('base64url')
    await tx.insert(sessions).values({ tokenHash: tokenHash(token), userId, expiresAt: now + sessionLifetime * 1000 })
    return token
  }

  function setCookie(reply: FastifyReply, token: string) {
    return reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: sessionLifetime })
  }

  app.decorateRequest('account', null)
  app.register(async (auth) => {
    await auth.register(rateLimit, { global: false })
    auth.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store') })

    auth.get('/api/auth/session', async (request) => ({ user: await getAccount(request) }))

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
        return { user, token: await createSession(tx, user.id, sessionHash(request)) }
      })
      if (!result) return reply.code(409).send({ message: 'Account already exists' })
      return setCookie(reply, result.token).code(201).send({ user: result.user })
    })

    auth.post<{ Body: { email: string; password: string } }>('/api/auth/login', {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { body: authBody(1) },
    }, async (request, reply) => {
      const [record] = await db.select({ ...accountFields, passwordHash: users.passwordHash }).from(users)
        .where(eq(users.email, request.body.email.toLowerCase()))
      const ok = await verifyPassword(request.body.password, record?.passwordHash)
      if (!record || !ok) return reply.code(401).send({ message: 'Invalid credentials' })

      const token = await db.transaction(tx => createSession(tx, record.id, sessionHash(request)))
      return setCookie(reply, token).send({ user: { id: record.id, email: record.email } })
    })

    auth.post('/api/auth/logout', async (request, reply) => {
      const hash = sessionHash(request)
      if (hash) await db.delete(sessions).where(eq(sessions.tokenHash, hash))
      return reply.clearCookie(cookieName, cookieOptions).code(204).send()
    })
  })

  return async (request: FastifyRequest, reply: FastifyReply) => {
    request.account = await getAccount(request)
    if (!request.account) return reply.code(401).send({ message: 'Authentication required' })
  }
}
