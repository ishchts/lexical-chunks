import cookie from '@fastify/cookie'
import { and, asc, count, eq, isNull, lte, or, sql } from 'drizzle-orm'
import Fastify from 'fastify'
import { reviewDelays, scheduleReview } from '../shared/schedule.js'
import { ratings, type Rating, type TrainingSnapshot, type TrainingState } from '../shared/training.js'
import { registerAuth } from './auth.js'
import type { Database } from './database.js'
import { chunks, userProgress, users } from './schema.js'

type DayQuery = { dayStart?: number }
const dayQuerySchema = {
  type: 'object',
  properties: { dayStart: { type: 'integer' } },
}

const activeChunk = eq(chunks.active, true)
const cardFields = { id: chunks.id, ru: chunks.ru, en: chunks.en, examples: chunks.examples }
const byId = asc(sql`${chunks.id} COLLATE "C"`)

function progressFor(userId: string) {
  return and(eq(chunks.id, userProgress.chunkId), eq(userProgress.userId, userId))
}

function inQueue(now: number) {
  return and(activeChunk, or(isNull(userProgress.chunkId), lte(userProgress.nextReviewAt, now)))
}

async function getTrainingState(
  db: Pick<Database, 'select'>, userId: string, now: number,
  dayStart = new Date(now).setHours(0, 0, 0, 0),
): Promise<TrainingState> {
  const [stats] = await db.select({
    totalCount: count(chunks.id),
    newCount: count(sql`case when ${userProgress.chunkId} is null then 1 end`),
    dueCount: count(sql`case when ${userProgress.nextReviewAt} <= ${now} then 1 end`),
    reviewedTodayCount: count(sql`case when ${userProgress.lastReviewedAt} between ${dayStart} and ${now} then 1 end`),
  }).from(chunks).leftJoin(userProgress, progressFor(userId)).where(activeChunk)

  const [result] = await db.select({ card: cardFields, intervalMs: userProgress.intervalMs }).from(chunks)
    .leftJoin(userProgress, progressFor(userId)).where(inQueue(now))
    .orderBy(sql`${userProgress.nextReviewAt} IS NULL`, asc(userProgress.nextReviewAt), byId)
    .limit(1)

  if (result) {
    return {
      card: { ...result.card, reviewDelaysMs: reviewDelays(result.intervalMs ?? 0, now) },
      nextReviewAt: null, stats,
    }
  }

  const [next] = await db.select({ at: userProgress.nextReviewAt }).from(userProgress)
    .innerJoin(chunks, eq(userProgress.chunkId, chunks.id))
    .where(and(activeChunk, eq(userProgress.userId, userId)))
    .orderBy(asc(userProgress.nextReviewAt)).limit(1)
  return { card: null, nextReviewAt: next?.at ?? null, stats }
}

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

  app.register(async (training) => {
    training.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      return requireAccount(request, reply)
    })

    training.get<{ Querystring: DayQuery }>('/api/training/next', {
      schema: { querystring: dayQuerySchema },
    }, async (request): Promise<TrainingSnapshot> => {
      const userId = request.account!.id
      const now = clock()
      return db.transaction(async (tx) => {
        const state = await getTrainingState(tx, userId, now, request.query.dayStart)
        const queue = await tx.select({ id: chunks.id }).from(chunks)
          .leftJoin(userProgress, progressFor(userId)).where(inQueue(now)).orderBy(byId)
        return { ...state, queueIds: queue.map(({ id }) => id) }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    })

    training.get('/api/training/export', async (_request, reply) => {
      reply.header('Content-Disposition', 'attachment; filename="lexical-chunks.json"')
      return db.select(cardFields).from(chunks).where(activeChunk).orderBy(byId)
    })

    training.get('/api/training/practice', async (request) => {
      return db.select(cardFields).from(chunks)
        .innerJoin(userProgress, progressFor(request.account!.id))
        .where(activeChunk).orderBy(byId)
    })

    training.post<{ Body: { chunkId: string; rating: Rating }; Querystring: DayQuery }>('/api/training/reviews', {
      schema: {
        querystring: dayQuerySchema,
        body: {
          type: 'object',
          required: ['chunkId', 'rating'],
          properties: {
            chunkId: { type: 'string', minLength: 1 },
            rating: { type: 'string', enum: ratings },
          },
        },
      },
    }, async (request, reply) => {
      const userId = request.account!.id
      const { chunkId, rating } = request.body
      const result = await db.transaction(async (tx) => {
        // Serialize this account's reviews even before a progress row exists.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
        const [card] = await tx.select({ id: chunks.id }).from(chunks)
          .where(and(eq(chunks.id, chunkId), activeChunk)).for('share')
        if (!card) return 404

        const now = clock()
        const [current] = await tx.select().from(userProgress)
          .where(and(eq(userProgress.userId, userId), eq(userProgress.chunkId, chunkId)))
        if (current && current.nextReviewAt > now) return 409

        const review = { ...scheduleReview(current?.intervalMs ?? 0, rating, now), lastReviewedAt: now }
        await tx.insert(userProgress).values({ userId, chunkId, ...review }).onConflictDoUpdate({
          target: [userProgress.userId, userProgress.chunkId], set: review,
        })
        return getTrainingState(tx, userId, now, request.query.dayStart)
      })

      if (result === 404) return reply.code(404).send({ message: 'Card not found' })
      if (result === 409) return reply.code(409).send({ message: 'Card is not due' })
      return result
    })
  })

  return app
}
