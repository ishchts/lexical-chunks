import { createHash, timingSafeEqual } from 'node:crypto'
import { and, asc, count, eq, isNull, lte, or, sql } from 'drizzle-orm'
import Fastify from 'fastify'
import { ratings, type Rating, type TrainingSnapshot, type TrainingState } from '../shared/training.js'
import type { Database } from './database.js'
import { scheduleReview } from './schedule.js'
import { chunks, progress } from './schema.js'

type DayQuery = { dayStart?: number }
const dayQuerySchema = {
  type: 'object',
  properties: { dayStart: { type: 'integer' } },
}

const activeChunk = eq(chunks.active, true)
const cardFields = { id: chunks.id, ru: chunks.ru, en: chunks.en, examples: chunks.examples }
const byId = asc(sql`${chunks.id} COLLATE "C"`)

function inQueue(now: number) {
  return and(activeChunk, or(isNull(progress.chunkId), lte(progress.nextReviewAt, now)))
}

async function getTrainingState(
  db: Pick<Database, 'select'>, now: number, dayStart = new Date(now).setHours(0, 0, 0, 0),
): Promise<TrainingState> {
  const [stats] = await db.select({
    totalCount: count(chunks.id),
    newCount: count(sql`case when ${progress.chunkId} is null then 1 end`),
    dueCount: count(sql`case when ${progress.nextReviewAt} <= ${now} then 1 end`),
    reviewedTodayCount: count(sql`case when ${progress.lastReviewedAt} between ${dayStart} and ${now} then 1 end`),
  }).from(chunks).leftJoin(progress, eq(progress.chunkId, chunks.id)).where(activeChunk)

  const [result] = await db.select({ card: cardFields, intervalMs: progress.intervalMs }).from(chunks)
    .leftJoin(progress, eq(progress.chunkId, chunks.id))
    .where(inQueue(now))
    .orderBy(sql`${progress.nextReviewAt} IS NULL`, asc(progress.nextReviewAt), byId)
    .limit(1)

  if (result) {
    const reviewDelaysMs = Object.fromEntries(ratings.map((rating) => [
      rating, scheduleReview(result.intervalMs ?? 0, rating, now).nextReviewAt - now,
    ])) as Record<Rating, number>
    return { card: { ...result.card, reviewDelaysMs }, nextReviewAt: null, stats }
  }

  const [next] = await db.select({ at: progress.nextReviewAt }).from(progress)
    .innerJoin(chunks, eq(progress.chunkId, chunks.id)).where(activeChunk)
    .orderBy(asc(progress.nextReviewAt)).limit(1)
  return { card: null, nextReviewAt: next?.at ?? null, stats }
}

type AppOptions = {
  clock?: () => number
  password?: string
  closeDatabase?: () => Promise<void>
}

export function buildApp(db: Database, { clock = Date.now, password, closeDatabase }: AppOptions = {}) {
  const app = Fastify()
  if (closeDatabase) app.addHook('onClose', closeDatabase)

  if (password) {
    const expected = createHash('sha256').update(`lexical:${password}`).digest()
    app.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.url === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) return
      const credentials = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.authorization ?? '')
      if (credentials) {
        const supplied = createHash('sha256').update(Buffer.from(credentials[1], 'base64')).digest()
        if (timingSafeEqual(expected, supplied)) return
      }
      return reply.header('WWW-Authenticate', 'Basic realm="Lexical Chunks", charset="UTF-8"')
        .header('Cache-Control', 'no-store')
        .code(401).send({ message: 'Authentication required' })
    })
  }
  app.get('/healthz', () => ({ status: 'ok' }))

  app.get<{ Querystring: DayQuery }>('/api/training/next', {
    schema: { querystring: dayQuerySchema },
  }, async (request, reply): Promise<TrainingSnapshot> => {
    reply.header('Cache-Control', 'no-store')
    const now = clock()
    return db.transaction(async (tx) => {
      const training = await getTrainingState(tx, now, request.query.dayStart)
      const queue = await tx.select({ id: chunks.id }).from(chunks)
        .leftJoin(progress, eq(progress.chunkId, chunks.id))
        .where(inQueue(now)).orderBy(byId)
      return { ...training, queueIds: queue.map(({ id }) => id) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get('/api/training/export', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    reply.header('Content-Disposition', 'attachment; filename="lexical-chunks.json"')
    return db.select(cardFields).from(chunks).where(activeChunk).orderBy(byId)
  })

  app.get('/api/training/practice', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db.select(cardFields).from(chunks)
      .innerJoin(progress, eq(progress.chunkId, chunks.id))
      .where(activeChunk).orderBy(byId)
  })

  app.post<{ Body: { chunkId: string; rating: Rating }; Querystring: DayQuery }>('/api/training/reviews', {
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
    const { chunkId, rating } = request.body
    const result = await db.transaction(async (tx) => {
      // The card row also exists when no progress row has been created yet.
      const [card] = await tx.select({ id: chunks.id }).from(chunks)
        .where(and(eq(chunks.id, chunkId), activeChunk)).for('update')
      if (!card) return 404

      const now = clock()
      const [current] = await tx.select({
        intervalMs: progress.intervalMs,
        nextReviewAt: progress.nextReviewAt,
      }).from(progress).where(eq(progress.chunkId, chunkId))

      if (current && current.nextReviewAt > now) return 409

      const review = { ...scheduleReview(current?.intervalMs ?? 0, rating, now), lastReviewedAt: now }
      await tx.insert(progress).values({ chunkId, ...review }).onConflictDoUpdate({
        target: progress.chunkId,
        set: review,
      })

      return getTrainingState(tx, now, request.query.dayStart)
    })

    if (result === 404) return reply.code(404).send({ message: 'Card not found' })
    if (result === 409) return reply.code(409).send({ message: 'Card is not due' })
    return result
  })

  return app
}
