import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PGlite } from '@electric-sql/pglite'
import fastifyStatic from '@fastify/static'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/server/app.js'
import { importContent, seedContent } from '../src/server/content.js'
import { migrationsFolder } from '../src/server/database.js'
import { chunks, progress } from '../src/server/schema.js'
import { transferSqlite } from '../src/server/sqlite-transfer.js'
import type { Chunk, Rating } from '../src/shared/training.js'

const first: Chunk = {
  id: 'find-out',
  ru: 'Выяснить',
  en: 'find out',
  examples: ['I will find out tomorrow.', 'How did you find out?'],
}
const second: Chunk = {
  id: 'get-back',
  ru: 'Вернуться',
  en: 'get back',
  examples: ['When did you get back?', 'I will get back by six.'],
}

let directory: string
let contentDirectory: string
let app: FastifyInstance
let now: number
const postgres = new PGlite()
const db = drizzle(postgres)

function start() {
  app = buildApp(db, { clock: () => now })
}

async function importCards(...cards: Chunk[]) {
  writeFileSync(join(contentDirectory, 'cards.json'), JSON.stringify(cards))
  await importContent(db, contentDirectory)
}

function next(dayStart?: number) {
  const query = dayStart === undefined ? '' : `?dayStart=${dayStart}`
  return app.inject({ method: 'GET', url: `/api/training/next${query}` })
}

function review(chunkId: string, rating: Rating, dayStart?: number) {
  const query = dayStart === undefined ? '' : `?dayStart=${dayStart}`
  return app.inject({
    method: 'POST',
    url: `/api/training/reviews${query}`,
    payload: { chunkId, rating },
  })
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder })
}, 15_000)

afterAll(() => postgres.close())

beforeEach(async () => {
  await postgres.exec('TRUNCATE TABLE progress, chunks')
  directory = mkdtempSync(join(tmpdir(), 'lexical-chunks-'))
  contentDirectory = join(directory, 'content')
  mkdirSync(contentDirectory)
  now = Date.UTC(2026, 0, 1)
  start()
})

afterEach(async () => {
  await app?.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('training API', () => {
  it('seeds a fresh deployment once and leaves training data intact on restart', async () => {
    expect(await seedContent(db)).toBe(30)
    const initial = (await next()).json()
    expect(initial.stats).toEqual({ totalCount: 30, newCount: 30, dueCount: 0, reviewedTodayCount: 0 })
    expect((await review(initial.card.id, 'good')).statusCode).toBe(200)
    const afterReview = (await next()).json()
    expect(await seedContent(db)).toBe(0)
    expect((await next()).json()).toEqual(afterReview)
  })

  it('requires the password for both the UI and API while keeping the health check public', async () => {
    await app.close()
    const password = 'local-test:✓'
    app = buildApp(db, { clock: () => now, password })
    writeFileSync(join(directory, 'index.html'), '<h1>Lexical Chunks</h1>')
    app.register(fastifyStatic, { root: directory })

    expect((await app.inject('/healthz')).statusCode).toBe(200)
    for (const url of ['/', '/api/training/next', '/api/training/practice', '/api/training/export']) {
      const response = await app.inject(url)
      expect(response.statusCode).toBe(401)
      expect(response.headers['www-authenticate']).toContain('Basic')
    }
    expect((await review(first.id, 'good')).statusCode).toBe(401)
    const authorization = 'Basic ' + Buffer.from(`lexical:${password}`).toString('base64')
    expect((await app.inject({ url: '/', headers: { authorization } })).body).toContain('Lexical Chunks')
    expect((await app.inject({ url: '/api/training/next', headers: { authorization } })).statusCode).toBe(200)
    const wrong = 'Basic ' + Buffer.from('lexical:wrong').toString('base64')
    expect((await app.inject({ url: '/api/training/next', headers: { authorization: wrong } })).statusCode).toBe(401)
  })

  it('archives missing cards outside the training, statistics and export while retaining their progress', async () => {
    await importCards(first, second)
    const dayStart = now
    await review(first.id, 'good', dayStart)
    await review(second.id, 'again', dayStart)
    const updated = { ...first, ru: 'Выяснить, узнать' }
    const replacement: Chunk = { ...second, id: 'work-out', en: 'work out', ru: 'Тренироваться' }
    const file = join(contentDirectory, 'cards.json')
    writeFileSync(file, JSON.stringify([updated, replacement]))
    await importContent(db, contentDirectory, { syncActive: true })

    expect((await next(dayStart)).json()).toMatchObject({
      card: replacement,
      queueIds: [replacement.id],
      stats: { totalCount: 2, newCount: 1, dueCount: 0, reviewedTodayCount: 1 },
    })
    const getPractice = () => app.inject({ method: 'GET', url: '/api/training/practice' })
    const getExport = () => app.inject({ method: 'GET', url: '/api/training/export' })
    expect((await getPractice()).json()).toEqual([updated])
    expect((await getExport()).json()).toEqual([updated, replacement])
    await review(replacement.id, 'easy', dayStart)

    expect((await next(dayStart)).json()).toMatchObject({
      card: null,
      nextReviewAt: Date.UTC(2026, 0, 2),
    })

    now += 10_000
    expect((await review(second.id, 'good', dayStart)).statusCode).toBe(404)
    writeFileSync(file, JSON.stringify([updated, second, replacement]))
    await importContent(db, contentDirectory)
    expect((await next(dayStart)).json()).toMatchObject({ card: null, stats: { totalCount: 2 } })

    await importContent(db, contentDirectory, { syncActive: true })
    expect((await next(dayStart)).json()).toMatchObject({
      card: second,
      stats: { totalCount: 3, newCount: 0, dueCount: 1, reviewedTodayCount: 3 },
    })
  })

  it('refuses to archive the active set when the replacement is empty', async () => {
    await importCards(first)
    writeFileSync(join(contentDirectory, 'cards.json'), '[]')
    await expect(importContent(db, contentDirectory, { syncActive: true })).rejects.toThrow()
    expect((await next()).json()).toMatchObject({ card: first, stats: { totalCount: 1 } })
  })

  it('downloads all cards in the content format, including cards scheduled for later', async () => {
    await importCards(second, first)
    await review(first.id, 'again')
    const before = (await next()).json()
    expect(before.queueIds).toEqual([second.id])

    const response = await app.inject({ method: 'GET', url: '/api/training/export' })
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-disposition']).toBe('attachment; filename="lexical-chunks.json"')
    expect(response.headers['content-type']).toMatch(/^application\/json/)
    expect(response.json()).toEqual([first, second])
    expect((await next()).json()).toEqual(before)
  })

  it('lists only previously reviewed cards for extra practice without changing training state', async () => {
    await importCards(first, second)
    const getPractice = () => app.inject({ method: 'GET', url: '/api/training/practice' })
    expect((await getPractice()).json()).toEqual([])

    const dayStart = now
    await review(first.id, 'again', dayStart)
    const before = (await next(dayStart)).json()
    const practice = await getPractice()
    expect(practice.statusCode).toBe(200)
    expect(practice.json()).toEqual([first])
    expect((await next(dayStart)).json()).toEqual(before)

    now += 10_000
    expect((await next(dayStart)).json().card.id).toBe(first.id)
    expect((await getPractice()).json()).toEqual([first])
    expect((await next(dayStart)).json().stats.reviewedTodayCount).toBe(1)
  })

  it('returns an empty queue when there is no content', async () => {
    const response = await next()
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      card: null,
      nextReviewAt: null,
      stats: { totalCount: 0, newCount: 0, dueCount: 0, reviewedTodayCount: 0 },
    })
  })

  it('returns the next new card with its translation and examples', async () => {
    await importCards(second, first)

    const response = await next()
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ card: first, nextReviewAt: null })
  })

  it('saves a grade, advances to the next card, and reports the first future review', async () => {
    await importCards(first, second)

    const response = await review(first.id, 'again')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ card: second, nextReviewAt: null })

    await review(second.id, 'good')
    expect((await next()).json()).toMatchObject({
      card: null,
      nextReviewAt: Date.UTC(2026, 0, 1, 0, 0, 10),
    })
  })

  it('puts a due card ahead of a new card even when the new ID sorts first', async () => {
    await importCards(first, second)
    await review(second.id, 'again')
    expect((await next()).json().card).toMatchObject(first)

    now = Date.UTC(2026, 0, 1, 0, 0, 10)
    expect((await next()).json().card).toMatchObject(second)
  })

  it('rejects a duplicate review with 409 and retains the original schedule', async () => {
    await importCards(first)
    await review(first.id, 'hard')

    now += 60_000
    const duplicate = await review(first.id, 'easy')
    expect(duplicate.statusCode).toBe(409)
    expect((await next()).json().nextReviewAt).toBe(Date.UTC(2026, 0, 2))
  })

  it('keeps progress after reimporting corrected content and restarting the app', async () => {
    await importCards(first)
    await review(first.id, 'good')

    const corrected = { ...first, ru: 'Выяснить, узнать' }
    await importCards(corrected)
    await importCards(corrected)
    await app.close()
    start()

    expect((await next()).json()).toMatchObject({ card: null, nextReviewAt: Date.UTC(2026, 0, 2) })
    now = Date.UTC(2026, 0, 2)
    expect((await next()).json().card).toMatchObject(corrected)
    expect((await review(first.id, 'good')).json().nextReviewAt).toBe(Date.UTC(2026, 0, 4))
  })

  it('previews the actual delays for new cards and scheduled repeats', async () => {
    await importCards(first)
    expect((await next()).json().card.reviewDelaysMs).toEqual({
      again: 10_000,
      hard: 86_400_000,
      good: 86_400_000,
      easy: 259_200_000,
    })

    await review(first.id, 'easy')
    now = Date.UTC(2026, 0, 4)
    expect((await next()).json().card.reviewDelaysMs).toEqual({
      again: 10_000,
      hard: 86_400_000,
      good: 518_400_000,
      easy: 648_000_000,
    })
    expect((await review(first.id, 'easy')).json().nextReviewAt).toBe(Date.UTC(2026, 0, 11, 12))
  })

  it('returns the queue IDs and keeps the total independent of review status', async () => {
    await importCards(first, second)
    const dayStart = now
    expect((await next(dayStart)).json()).toMatchObject({
      queueIds: [first.id, second.id],
      stats: { totalCount: 2, newCount: 2, dueCount: 0, reviewedTodayCount: 0 },
    })
    expect((await review(first.id, 'again', dayStart)).json().stats).toEqual({
      totalCount: 2, newCount: 1, dueCount: 0, reviewedTodayCount: 1,
    })

    now += 10_000
    expect((await next(dayStart)).json()).toMatchObject({
      queueIds: [first.id, second.id],
      stats: { totalCount: 2, newCount: 1, dueCount: 1, reviewedTodayCount: 1 },
    })
    expect((await review(first.id, 'good', dayStart)).json().stats).toEqual({
      totalCount: 2, newCount: 1, dueCount: 0, reviewedTodayCount: 1,
    })
    expect((await review(second.id, 'good', dayStart)).json()).toMatchObject({
      card: null,
      stats: { totalCount: 2, newCount: 0, dueCount: 0, reviewedTodayCount: 2 },
    })
  })

  it('uses the browser day boundary and persists the count across a restart', async () => {
    await importCards(first, second)
    const midnightInMoscow = Date.UTC(2026, 0, 1, 21)
    now = midnightInMoscow - 1
    await review(first.id, 'good', Date.UTC(2025, 11, 31, 21))
    now = midnightInMoscow
    expect((await next(midnightInMoscow)).json().stats.reviewedTodayCount).toBe(0)
    await review(second.id, 'good', midnightInMoscow)

    await app.close()
    start()
    expect((await next(midnightInMoscow)).json().stats.reviewedTodayCount).toBe(1)
  })

  it('counts reviews made earlier today before the statistics migration', async () => {
    const legacyFile = join(directory, 'legacy.sqlite')
    const legacyDb = new DatabaseSync(legacyFile)
    try {
      legacyDb.exec(readFileSync(new URL('../drizzle/sqlite/0000_initial.sql', import.meta.url), 'utf8'))
      const insertCard = legacyDb.prepare('INSERT INTO chunks (id, ru, en, examples) VALUES (?, ?, ?, ?)')
      for (const { id, ru, en, examples } of [first, second]) {
        insertCard.run(id, ru, en, JSON.stringify(examples))
      }
      const insertProgress = legacyDb.prepare(
        'INSERT INTO progress (chunk_id, interval_ms, next_review_at) VALUES (?, ?, ?)',
      )
      insertProgress.run(first.id, 0, Date.UTC(2026, 0, 1, 0, 10))
      insertProgress.run(second.id, 86_400_000, Date.UTC(2026, 0, 2))
    } finally {
      legacyDb.close()
    }

    const dayStart = now
    now = Date.UTC(2026, 0, 1, 0, 5)
    await transferSqlite(db, legacyFile, join(directory, 'backup.sqlite'))
    expect((await next(dayStart)).json()).toMatchObject({
      nextReviewAt: Date.UTC(2026, 0, 1, 0, 10),
      stats: { newCount: 0, dueCount: 0, reviewedTodayCount: 2 },
    })
  })

  it('replaces an untouched seed with the SQLite snapshot including archived cards and exact WAL progress', async () => {
    const legacyFile = join(directory, 'current.sqlite')
    const legacyDb = new DatabaseSync(legacyFile)
    try {
      legacyDb.exec('PRAGMA journal_mode = WAL')
      for (const migration of ['0000_initial', '0001_review_statistics', '0002_archive_chunks']) {
        legacyDb.exec(readFileSync(new URL(`../drizzle/sqlite/${migration}.sql`, import.meta.url), 'utf8'))
      }
      const insertCard = legacyDb.prepare('INSERT INTO chunks (id, ru, en, examples, active) VALUES (?, ?, ?, ?, ?)')
      insertCard.run(first.id, first.ru, first.en, JSON.stringify(first.examples), 1)
      insertCard.run(second.id, second.ru, second.en, JSON.stringify(second.examples), 0)
      const intervalMs = 3_456_000_000
      const nextReviewAt = now + intervalMs
      legacyDb.prepare('INSERT INTO progress VALUES (?, ?, ?, ?)').run(second.id, intervalMs, nextReviewAt, now)
      const seed = [first, second]
      const seedFile = join(contentDirectory, 'cards.json')
      writeFileSync(seedFile, JSON.stringify(seed))
      await seedContent(db, contentDirectory)

      await importCards(first, { ...second, ru: 'Изменённая карточка' })
      await expect(transferSqlite(db, legacyFile, join(directory, 'edited.sqlite'), seed)).rejects.toThrow('пустая PostgreSQL')
      await importCards(...seed)
      expect((await review(first.id, 'good')).statusCode).toBe(200)
      await expect(transferSqlite(db, legacyFile, join(directory, 'reviewed.sqlite'), seed)).rejects.toThrow('пустая PostgreSQL')
      expect(await db.select().from(progress)).toHaveLength(1)
      await db.delete(progress)
      const result = await transferSqlite(db, legacyFile, join(directory, 'backup.sqlite'), seed)
      expect(result).toEqual({ cards: 2, active: 1, progress: 1 })
      expect(await db.select().from(chunks).orderBy(chunks.id)).toEqual([
        { ...first, active: true }, { ...second, active: false },
      ])
      expect(await db.select().from(progress)).toEqual([{
        chunkId: second.id, intervalMs, nextReviewAt, lastReviewedAt: now,
      }])
      await expect(transferSqlite(db, legacyFile, join(directory, 'retry.sqlite'), seed)).rejects.toThrow('пустая PostgreSQL')
      expect(await db.select().from(progress)).toHaveLength(1)
    } finally {
      legacyDb.close()
    }
  })
})
