import { and, asc, count, eq, isNull, lte, or, sql } from 'drizzle-orm'
import { reviewDelays, scheduleReview } from '../shared/schedule.js'
import type { Rating, TrainingSnapshot, TrainingState } from '../shared/training.js'
import type { Database } from './database.js'
import { chunks, userProgress, users } from './schema.js'

const activeChunk = eq(chunks.active, true)
const cardFields = { id: chunks.id, ru: chunks.ru, en: chunks.en, examples: chunks.examples }
const byId = asc(sql`${chunks.id} COLLATE "C"`)

type ReviewInput = {
  userId: string
  chunkId: string
  rating: Rating
  clock: () => number
  dayStart?: number
}

type ReviewResult =
  | { kind: 'saved'; state: TrainingState }
  | { kind: 'not-found' }
  | { kind: 'not-due' }

export function loadTrainingSnapshot(
  db: Database, userId: string, now: number, dayStart?: number,
): Promise<TrainingSnapshot> {
  // Статистика, следующая карточка и список ID читаются из одной версии очереди.
  return db.transaction(async (tx) => {
    const state = await readTrainingState(tx, userId, now, dayStart)
    const queue = await tx.select({ id: chunks.id }).from(chunks)
      .leftJoin(userProgress, progressFor(userId)).where(inQueue(now)).orderBy(byId)
    return { ...state, queueIds: queue.map(({ id }) => id) }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export function listPracticeCards(db: Database, userId: string) {
  return db.select(cardFields).from(chunks)
    .innerJoin(userProgress, progressFor(userId))
    .where(activeChunk).orderBy(byId)
}

export function listExportCards(db: Database) {
  return db.select(cardFields).from(chunks).where(activeChunk).orderBy(byId)
}

export function saveTrainingReview(
  db: Database, { userId, chunkId, rating, clock, dayStart }: ReviewInput,
): Promise<ReviewResult> {
  return db.transaction(async (tx) => {
    // Строка аккаунта позволяет упорядочить параллельные оценки, даже если прогресс ещё не создан.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
    const [card] = await tx.select({ id: chunks.id }).from(chunks)
      .where(and(eq(chunks.id, chunkId), activeChunk)).for('share')
    if (!card) return { kind: 'not-found' }

    const now = clock()
    const [current] = await tx.select().from(userProgress)
      .where(and(eq(userProgress.userId, userId), eq(userProgress.chunkId, chunkId)))
    if (current && current.nextReviewAt > now) return { kind: 'not-due' }

    const review = { ...scheduleReview(current?.intervalMs ?? 0, rating, now), lastReviewedAt: now }
    await tx.insert(userProgress).values({ userId, chunkId, ...review }).onConflictDoUpdate({
      target: [userProgress.userId, userProgress.chunkId], set: review,
    })

    return { kind: 'saved', state: await readTrainingState(tx, userId, now, dayStart) }
  })
}

function progressFor(userId: string) {
  // Фильтр владельца в LEFT JOIN сохраняет карточки без личного прогресса.
  return and(eq(chunks.id, userProgress.chunkId), eq(userProgress.userId, userId))
}

function inQueue(now: number) {
  return and(activeChunk, or(isNull(userProgress.chunkId), lte(userProgress.nextReviewAt, now)))
}

async function readTrainingState(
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
