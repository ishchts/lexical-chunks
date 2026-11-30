import { backup, DatabaseSync } from 'node:sqlite'
import { eq, sql } from 'drizzle-orm'
import type { Chunk } from '../shared/training.js'
import type { Database } from './database.js'
import { chunks, progress, userProgress, users } from './schema.js'

function readSnapshot(file: string) {
  const source = new DatabaseSync(file, { readOnly: true })
  try {
    if (source.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
        || source.prepare('PRAGMA foreign_key_check').all().length > 0) {
      throw new Error('Некорректная копия SQLite')
    }

    const cards: (typeof chunks.$inferInsert)[] = source.prepare('SELECT * FROM chunks ORDER BY id').all()
      .map(({ id, ru, en, examples, active }) => {
        if (typeof id !== 'string' || typeof ru !== 'string' || typeof en !== 'string'
            || typeof examples !== 'string' || (active !== undefined && active !== 0 && active !== 1)) {
          throw new Error('Некорректная карточка в SQLite')
        }
        const parsed: unknown = JSON.parse(examples)
        if (!Array.isArray(parsed) || !parsed.every((example) => typeof example === 'string')) {
          throw new Error(`Некорректные примеры для ${id}`)
        }
        return { id, ru, en, examples: parsed, active: active === undefined || active === 1 }
      })

    const reviews: (typeof progress.$inferInsert)[] = source.prepare('SELECT * FROM progress ORDER BY chunk_id').all()
      .map(({ chunk_id, interval_ms, next_review_at, last_reviewed_at }) => {
        if (typeof chunk_id !== 'string' || typeof interval_ms !== 'number' || !Number.isSafeInteger(interval_ms)
            || typeof next_review_at !== 'number' || !Number.isSafeInteger(next_review_at)) {
          throw new Error('Некорректный прогресс в SQLite')
        }
        // Snapshots preceding the statistics migration used a ten-minute Again delay.
        const lastReviewedAt = last_reviewed_at === undefined
          ? next_review_at - (interval_ms === 0 ? 600_000 : interval_ms)
          : last_reviewed_at
        if (lastReviewedAt !== null && (typeof lastReviewedAt !== 'number' || !Number.isSafeInteger(lastReviewedAt))) {
          throw new Error(`Некорректное время оценки для ${chunk_id}`)
        }
        return { chunkId: chunk_id, intervalMs: interval_ms, nextReviewAt: next_review_at, lastReviewedAt }
      })
    return { cards, reviews }
  } finally {
    source.close()
  }
}

export async function transferSqlite(db: Database, sourceFile: string, backupFile: string, seed: Chunk[] = []) {
  const source = new DatabaseSync(sourceFile, { readOnly: true })
  try {
    await backup(source, backupFile)
  } finally {
    source.close()
  }

  const { cards, reviews } = readSnapshot(backupFile)
  await db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${chunks}, ${progress}, ${userProgress} IN SHARE ROW EXCLUSIVE MODE`)
    const existingCards = await tx.select().from(chunks).limit(seed.length + 1)
    if (existingCards.length > 0) {
      const bundled = new Map(seed.map((card) => [card.id, card]))
      const onlySeed = existingCards.length === bundled.size && existingCards.every((card) => {
        const expected = bundled.get(card.id)
        return expected && card.active && card.ru === expected.ru && card.en === expected.en
          && JSON.stringify(card.examples) === JSON.stringify(expected.examples)
      })
      const [existingReview] = await tx.select({ id: progress.chunkId }).from(progress).limit(1)
      const [accountReview] = await tx.select({ id: userProgress.chunkId }).from(userProgress).limit(1)
      if (!onlySeed || existingReview || accountReview) {
        throw new Error('Для переноса SQLite нужна пустая PostgreSQL или исходный стартовый набор без оценок и изменений.')
      }
      await tx.delete(chunks)
    }
    for (let i = 0; i < cards.length; i += 1000) {
      await tx.insert(chunks).values(cards.slice(i, i + 1000))
    }
    for (let i = 0; i < reviews.length; i += 1000) {
      await tx.insert(progress).values(reviews.slice(i, i + 1000))
    }
  })
  return { cards: cards.length, active: cards.filter((card) => card.active).length, progress: reviews.length }
}

export async function claimLegacyProgress(db: Database, email: string) {
  const [user] = await db.select({ id: users.id }).from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
  if (!user) throw new Error('Сначала зарегистрируйте аккаунт с этим email.')

  const copied = await db.insert(userProgress).select(
    db.select({
      userId: sql<string>`${user.id}::uuid`.as('user_id'),
      chunkId: progress.chunkId,
      intervalMs: progress.intervalMs,
      nextReviewAt: progress.nextReviewAt,
      lastReviewedAt: progress.lastReviewedAt,
    }).from(progress),
  ).onConflictDoNothing().returning({ id: userProgress.chunkId })
  return copied.length
}
