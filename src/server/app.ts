import { asc, eq, isNull, lte, or, sql } from 'drizzle-orm'
import Fastify from 'fastify'
import { ratings, type Rating, type TrainingState } from '../shared/training.js'
import type { Database } from './database.js'
import { scheduleReview } from './schedule.js'
import { chunks, progress } from './schema.js'

function getNextCard(db: Pick<Database, 'select'>, now: number): TrainingState {
  const result = db.select({ card: chunks }).from(chunks)
    .leftJoin(progress, eq(progress.chunkId, chunks.id))
    .where(or(isNull(progress.chunkId), lte(progress.nextReviewAt, now)))
    .orderBy(sql`${progress.nextReviewAt} IS NULL`, asc(progress.nextReviewAt), asc(chunks.id))
    .limit(1)
    .get()

  if (result) return { card: result.card, nextReviewAt: null }

  const next = db.select({ at: progress.nextReviewAt }).from(progress)
    .orderBy(asc(progress.nextReviewAt)).limit(1).get()
  return { card: null, nextReviewAt: next?.at ?? null }
}

export function buildApp(db: Database, clock = Date.now) {
  const app = Fastify()
  app.addHook('onClose', async () => db.$client.close())

  app.get('/api/training/next', (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return getNextCard(db, clock())
  })

  app.post<{ Body: { chunkId: string; rating: Rating } }>('/api/training/reviews', {
    schema: {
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
        .where(eq(chunks.id, chunkId))
        .get()

      if (!current) return 404
      if (current.nextReviewAt !== null && current.nextReviewAt > now) return 409

      const review = scheduleReview(current.intervalMs ?? 0, rating, now)
      tx.insert(progress).values({ chunkId, ...review }).onConflictDoUpdate({
        target: progress.chunkId,
        set: review,
      }).run()

      return getNextCard(tx, now)
    }, { behavior: 'immediate' })

    if (result === 404) return reply.code(404).send({ message: 'Card not found' })
    if (result === 409) return reply.code(409).send({ message: 'Card is not due' })
    return result
  })

  return app
}
