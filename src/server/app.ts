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

function inQueue(now: number) {
  return and(activeChunk, or(isNull(progress.chunkId), lte(progress.nextReviewAt, now)))
}

function getTrainingState(
  db: Pick<Database, 'select'>, now: number, dayStart = new Date(now).setHours(0, 0, 0, 0),
): TrainingState {
  const stats = db.select({
    totalCount: count(chunks.id),
    newCount: count(sql`case when ${progress.chunkId} is null then 1 end`),
    dueCount: count(sql`case when ${progress.nextReviewAt} <= ${now} then 1 end`),
    reviewedTodayCount: count(sql`case when ${progress.lastReviewedAt} between ${dayStart} and ${now} then 1 end`),
  }).from(chunks).leftJoin(progress, eq(progress.chunkId, chunks.id)).where(activeChunk).get()!

  const result = db.select({ card: cardFields, intervalMs: progress.intervalMs }).from(chunks)
    .leftJoin(progress, eq(progress.chunkId, chunks.id))
    .where(inQueue(now))
    .orderBy(sql`${progress.nextReviewAt} IS NULL`, asc(progress.nextReviewAt), asc(chunks.id))
    .limit(1)
    .get()

  if (result) {
    const reviewDelaysMs = Object.fromEntries(ratings.map((rating) => [
      rating, scheduleReview(result.intervalMs ?? 0, rating, now).nextReviewAt - now,
    ])) as Record<Rating, number>
    return { card: { ...result.card, reviewDelaysMs }, nextReviewAt: null, stats }
  }

  const next = db.select({ at: progress.nextReviewAt }).from(progress)
    .innerJoin(chunks, eq(progress.chunkId, chunks.id)).where(activeChunk)
    .orderBy(asc(progress.nextReviewAt)).limit(1).get()
  return { card: null, nextReviewAt: next?.at ?? null, stats }
}

export function buildApp(db: Database, clock = Date.now) {
  const app = Fastify()
  app.addHook('onClose', async () => db.$client.close())

  app.get<{ Querystring: DayQuery }>('/api/training/next', {
    schema: { querystring: dayQuerySchema },
  }, (request, reply): TrainingSnapshot => {
    reply.header('Cache-Control', 'no-store')
    const now = clock()
    return db.transaction((tx) => {
      const training = getTrainingState(tx, now, request.query.dayStart)
      const queue = tx.select({ id: chunks.id }).from(chunks)
        .leftJoin(progress, eq(progress.chunkId, chunks.id))
        .where(inQueue(now)).orderBy(asc(chunks.id)).all()
      return { ...training, queueIds: queue.map(({ id }) => id) }
    })
  })

  app.get('/api/training/export', (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    reply.header('Content-Disposition', 'attachment; filename="lexical-chunks.json"')
    return db.select(cardFields).from(chunks).where(activeChunk).orderBy(asc(chunks.id)).all()
  })

  app.get('/api/training/practice', (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return db.select(cardFields).from(chunks)
      .innerJoin(progress, eq(progress.chunkId, chunks.id))
      .where(activeChunk).orderBy(asc(chunks.id)).all()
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
  }, (request, reply) => {
    const { chunkId, rating } = request.body
    const result = db.transaction((tx) => {
      const now = clock()
      const current = tx.select({
        intervalMs: progress.intervalMs,
        nextReviewAt: progress.nextReviewAt,
      }).from(chunks)
        .leftJoin(progress, eq(progress.chunkId, chunks.id))
        .where(and(eq(chunks.id, chunkId), activeChunk))
        .get()

      if (!current) return 404
      if (current.nextReviewAt !== null && current.nextReviewAt > now) return 409

      const review = { ...scheduleReview(current.intervalMs ?? 0, rating, now), lastReviewedAt: now }
      tx.insert(progress).values({ chunkId, ...review }).onConflictDoUpdate({
        target: progress.chunkId,
        set: review,
      }).run()

      return getTrainingState(tx, now, request.query.dayStart)
    }, { behavior: 'immediate' })

    if (result === 404) return reply.code(404).send({ message: 'Card not found' })
    if (result === 409) return reply.code(409).send({ message: 'Card is not due' })
    return result
  })

  return app
}
