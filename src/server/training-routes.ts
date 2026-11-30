import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify'
import { ratings, type Rating } from '../shared/training.js'
import type { Database } from './database.js'
import { listExportCards, listPracticeCards, loadTrainingSnapshot, saveTrainingReview } from './training.js'

type DayQuery = { dayStart?: number }
const dayQuerySchema = {
  type: 'object',
  properties: { dayStart: { type: 'integer' } },
}

export function registerTrainingRoutes(
  app: FastifyInstance, db: Database, clock: () => number, requireAccount: onRequestAsyncHookHandler,
) {
  app.register(async (training) => {
    training.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store')
    })
    training.addHook('onRequest', requireAccount)

    training.get<{ Querystring: DayQuery }>('/api/training/next', {
      schema: { querystring: dayQuerySchema },
    }, async (request) => loadTrainingSnapshot(db, request.account!.id, clock(), request.query.dayStart))

    training.get('/api/training/export', async (_request, reply) => {
      reply.header('Content-Disposition', 'attachment; filename="lexical-chunks.json"')
      return listExportCards(db)
    })

    training.get('/api/training/practice', async (request) => listPracticeCards(db, request.account!.id))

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
      const result = await saveTrainingReview(db, {
        userId: request.account!.id,
        chunkId: request.body.chunkId,
        rating: request.body.rating,
        dayStart: request.query.dayStart,
        clock,
      })

      switch (result.kind) {
        case 'saved': return result.state
        case 'not-found': return reply.code(404).send({ message: 'Card not found' })
        case 'not-due': return reply.code(409).send({ message: 'Card is not due' })
      }
    })
  })
}
