import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Database } from './database.js'
import { sessions, users } from './schema.js'

const sessionLifetime = 30 * 86_400

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function createSessions(db: Database, secureCookies: boolean, clock: () => number) {
  const cookieName = secureCookies ? '__Host-lexical-session' : 'lexical-session'
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'lax' as const, path: '/' }

  function sessionHash(request: FastifyRequest) {
    const token = request.cookies[cookieName]
    return token && /^[a-zA-Z0-9_-]{43}$/.test(token) ? tokenHash(token) : null
  }

  async function readAccount(request: FastifyRequest) {
    const hash = sessionHash(request)
    // Без подходящей cookie гостевой запрос может обойтись без БД.
    if (!hash) return null
    const [account] = await db.select({ id: users.id, email: users.email }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hash), gt(sessions.expiresAt, clock())))
    return account ?? null
  }

  async function issueSession(tx: Pick<Database, 'insert' | 'delete'>, userId: string, request: FastifyRequest) {
    const oldHash = sessionHash(request)
    const now = clock()
    await tx.delete(sessions).where(lte(sessions.expiresAt, now))
    if (oldHash) await tx.delete(sessions).where(eq(sessions.tokenHash, oldHash))
    const token = randomBytes(32).toString('base64url')
    await tx.insert(sessions).values({ tokenHash: tokenHash(token), userId, expiresAt: now + sessionLifetime * 1000 })
    return token
  }

  function setSessionCookie(reply: FastifyReply, token: string) {
    return reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: sessionLifetime })
  }

  async function revokeSession(request: FastifyRequest, reply: FastifyReply) {
    const hash = sessionHash(request)
    if (hash) await db.delete(sessions).where(eq(sessions.tokenHash, hash))
    reply.clearCookie(cookieName, cookieOptions)
  }

  return { readAccount, issueSession, setSessionCookie, revokeSession, sessionHash }
}
