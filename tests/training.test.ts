import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PGlite } from '@electric-sql/pglite'
import fastifyStatic from '@fastify/static'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/server/app.js'
import { bundledContent, importContent, readContent, seedContent } from '../src/server/content.js'
import { migrationsFolder } from '../src/server/database.js'
import { chunks, progress, sessions, userProgress, users } from '../src/server/schema.js'
import { claimLegacyProgress, transferSqlite } from '../src/server/sqlite-transfer.js'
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
let cookie: string
const postgres = new PGlite()
const db = drizzle(postgres)

function start() {
  app = buildApp(db, { clock: () => now })
}

async function importCards(...cards: Chunk[]) {
  writeFileSync(join(contentDirectory, 'cards.json'), JSON.stringify(cards))
  await importContent(db, contentDirectory)
}

function trainingGet(url: string, credential = cookie) {
  return app.inject({ method: 'GET', url, headers: { cookie: credential } })
}

function next(dayStart?: number, credential = cookie) {
  const query = dayStart === undefined ? '' : `?dayStart=${dayStart}`
  return trainingGet(`/api/training/next${query}`, credential)
}

function review(chunkId: string, rating: Rating, dayStart?: number, credential = cookie) {
  const query = dayStart === undefined ? '' : `?dayStart=${dayStart}`
  return app.inject({
    method: 'POST',
    url: `/api/training/reviews${query}`,
    headers: { cookie: credential },
    payload: { chunkId, rating },
  })
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder })
}, 15_000)

afterAll(() => postgres.close())

beforeEach(async () => {
  await postgres.exec('TRUNCATE TABLE sessions, user_blocks, user_progress, users, progress, chunks')
  directory = mkdtempSync(join(tmpdir(), 'lexical-chunks-'))
  contentDirectory = join(directory, 'content')
  mkdirSync(contentDirectory)
  now = Date.UTC(2026, 0, 1)
  const [user] = await db.insert(users).values({ email: 'learner@example.test', passwordHash: 'unused-in-fixtures' }).returning()
  const token = randomBytes(32).toString('base64url')
  await db.insert(sessions).values({
    tokenHash: createHash('sha256').update(token).digest('hex'),
    userId: user.id, expiresAt: now + 86_400_000 * 60,
  })
  cookie = 'lexical-session=' + token
  start()
})

afterEach(async () => {
  await app?.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('training API', () => {
  it('seeds a fresh deployment once and leaves training data intact on restart', async () => {
    expect(await seedContent(db)).toBe(109)
    const initial = (await next()).json()
    expect(initial.stats).toEqual({ totalCount: 109, newCount: 109, dueCount: 0, reviewedTodayCount: 0 })
    expect((await review(initial.card.id, 'good')).statusCode).toBe(200)
    const afterReview = (await next()).json()
    expect(await seedContent(db)).toBe(0)
    expect((await next()).json()).toEqual(afterReview)
  })

  it('activates and expands the A1–A2 deck on upgrade while preserving personal progress', async () => {
    const baseContent = new URL('../content/lexical-chunks-a1-a2.json', import.meta.url)
    const deck: Chunk[] = JSON.parse(readFileSync(baseContent, 'utf8'))
    const generalContent = new URL('../content/lexical-chunks-a1-a2-extra-general.json', import.meta.url)
    const general: Chunk[] = JSON.parse(readFileSync(generalContent, 'utf8'))
    const conversationContent = new URL('../content/lexical-chunks-a1-a2-conversation.json', import.meta.url)
    const conversation: Chunk[] = JSON.parse(readFileSync(conversationContent, 'utf8'))
    const restoredIds = ['i-dont-mind', 'id-rather', 'im-used-to', 'come-up-with', 'at-the-same-time']
    const restored = restoredIds.map(id => conversation.find(card => card.id === id)!)
    const retained = deck.find(card => card.id === 'i-need-to')!
    const returning = deck.find(card => card.id === 'it-depends-on')!
    await importCards({ ...retained, ru: 'Старый перевод' }, returning, first, second, ...restored)
    for (const card of [retained, returning, first, ...restored]) {
      expect((await review(card.id, 'good', now)).statusCode).toBe(200)
    }
    await db.update(chunks).set({ active: false }).where(eq(chunks.id, returning.id))
    const before = await db.select().from(userProgress).orderBy(userProgress.chunkId)

    const migration = new URL('../drizzle/postgres/0002_activate_a1_a2.sql', import.meta.url)
    await postgres.exec(readFileSync(migration, 'utf8'))

    const exported = (await trainingGet('/api/training/export')).json()
    expect(exported).toHaveLength(60)
    expect(Object.fromEntries(exported.map((card: Chunk) => [card.id, card])))
      .toEqual(Object.fromEntries(deck.map(card => [card.id, card])))
    expect((await next(now)).json().stats)
      .toEqual({ totalCount: 60, newCount: 58, dueCount: 0, reviewedTodayCount: 2 })
    expect(await db.select().from(userProgress).orderBy(userProgress.chunkId)).toEqual(before)
    expect(await db.select({ active: chunks.active }).from(chunks).where(eq(chunks.id, first.id)))
      .toEqual([{ active: false }])

    const generalMigration = new URL('../drizzle/postgres/0003_add_a1_a2_general.sql', import.meta.url)
    await postgres.exec(readFileSync(generalMigration, 'utf8'))

    const expanded: Chunk[] = (await trainingGet('/api/training/export')).json()
    expect(expanded).toHaveLength(90)
    expect(Object.fromEntries(expanded.map(card => [card.id, card])))
      .toEqual(Object.fromEntries([...deck, ...general].map(card => [card.id, card])))
    expect((await next(now)).json().stats)
      .toEqual({ totalCount: 90, newCount: 87, dueCount: 0, reviewedTodayCount: 3 })
    expect(await db.select().from(userProgress).orderBy(userProgress.chunkId)).toEqual(before)

    const conversationMigration = new URL('../drizzle/postgres/0005_add_a1_a2_conversation.sql', import.meta.url)
    await postgres.exec(readFileSync(conversationMigration, 'utf8'))

    const complete: Chunk[] = (await trainingGet('/api/training/export')).json()
    expect(complete).toHaveLength(109)
    expect(Object.fromEntries(complete.map(card => [card.id, card])))
      .toEqual(Object.fromEntries(readContent(bundledContent).map(card => [card.id, card])))
    expect((await next(now)).json().stats)
      .toEqual({ totalCount: 109, newCount: 101, dueCount: 0, reviewedTodayCount: 8 })
    expect(await db.select().from(userProgress).orderBy(userProgress.chunkId)).toEqual(before)
    expect(await db.select({ active: chunks.active }).from(chunks).where(eq(chunks.id, second.id)))
      .toEqual([{ active: false }])
  })

  it('serves the UI publicly and protects every training route with the session', async () => {
    writeFileSync(join(directory, 'index.html'), '<h1>Lexical Chunks</h1>')
    app.register(fastifyStatic, { root: directory })

    expect((await app.inject('/healthz')).statusCode).toBe(200)
    expect((await app.inject('/')).body).toContain('Lexical Chunks')
    expect((await app.inject('/api/auth/session')).json()).toEqual({ user: null })
    for (const url of ['/api/training/next', '/api/training/practice', '/api/training/export']) {
      expect((await app.inject(url)).statusCode).toBe(401)
    }
    expect((await review(first.id, 'good', undefined, '')).statusCode).toBe(401)
    expect((await next()).statusCode).toBe(200)
  })

  it('starts a guest session check without a database lookup', async () => {
    const unavailable = new Proxy(db, { get() { throw new Error('Guest accessed the database') } })
    const isolated = buildApp(unavailable)
    try {
      expect((await isolated.inject('/api/auth/session')).json()).toEqual({ user: null })
      expect((await isolated.inject('/api/training/next')).statusCode).toBe(401)
    } finally {
      await isolated.close()
    }
  })

  it('registers with optional progress, syncs an account across sessions, and isolates other users', async () => {
    await importCards(first, second)
    await app.close()
    app = buildApp(db, { clock: () => now, secureCookies: true })
    const credentials = { email: 'Personal@example.test', password: 'test-long-passphrase' }
    const register = await app.inject({
      method: 'POST', url: '/api/auth/register', payload: {
        ...credentials,
        guestProgress: [
          { chunkId: first.id, intervalMs: 0, nextReviewAt: now + 10_000, lastReviewedAt: now },
          { chunkId: 'missing', intervalMs: 0, nextReviewAt: now + 10_000, lastReviewedAt: now },
        ],
      },
    })
    expect(register.statusCode).toBe(201)
    expect(register.json().user.email).toBe('personal@example.test')
    const firstSetCookie = String(register.headers['set-cookie'])
    expect(firstSetCookie).toMatch(/^__Host-lexical-session=.+;.*HttpOnly/)
    expect(firstSetCookie).toContain('Secure')
    expect(firstSetCookie).toContain('SameSite=Lax')
    const personal = firstSetCookie.split(';')[0]
    const accountRows = await db.select().from(userProgress)
    expect(accountRows.map(row => row.chunkId)).toEqual([first.id])
    expect((await next(now, personal)).json().stats).toMatchObject({ newCount: 1, reviewedTodayCount: 1 })

    const invalid = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { ...credentials, password: 'incorrect' },
    })
    expect(invalid.statusCode).toBe(401)
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: credentials })
    expect(login.statusCode).toBe(200)
    const otherDevice = String(login.headers['set-cookie']).split(';')[0]
    expect(otherDevice).not.toBe(personal)
    expect((await review(second.id, 'good', now, otherDevice)).statusCode).toBe(200)
    expect((await next(now, personal)).json().stats.reviewedTodayCount).toBe(2)

    const other = await app.inject({
      method: 'POST', url: '/api/auth/register',
      payload: { ...credentials, email: 'other@example.test' },
    })
    expect(other.statusCode).toBe(201)
    const otherCookie = String(other.headers['set-cookie']).split(';')[0]
    expect((await next(now, otherCookie)).json().stats).toMatchObject({ newCount: 2, reviewedTodayCount: 0 })
    expect((await trainingGet('/api/training/practice', otherCookie)).json()).toEqual([])

    const crossSite = await app.inject({
      method: 'POST', url: '/api/training/reviews',
      headers: { cookie: personal, origin: 'https://other.example.test' },
      payload: { chunkId: second.id, rating: 'easy' },
    })
    expect(crossSite.statusCode).toBe(403)

    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: personal } })
    expect(logout.statusCode).toBe(204)
    expect(String(logout.headers['set-cookie'])).toContain('Max-Age=0')
    expect((await next(now, personal)).statusCode).toBe(401)
    expect((await next(now, otherDevice)).statusCode).toBe(200)
    now += 30 * 86_400_000
    expect((await next(now, otherDevice)).statusCode).toBe(401)
  })

  it('rate-limits both account registration and login', async () => {
    for (const [path, limit] of [['register', 5], ['login', 10]] as const) {
      const send = () => app.inject({ method: 'POST', url: `/api/auth/${path}`, payload: {} })
      for (let i = 0; i < limit; i++) expect((await send()).statusCode).toBe(400)
      expect((await send()).statusCode).toBe(429)
    }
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
    const getPractice = () => trainingGet('/api/training/practice')
    const getExport = () => trainingGet('/api/training/export')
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

    const response = await trainingGet('/api/training/export')
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-disposition']).toBe('attachment; filename="lexical-chunks.json"')
    expect(response.headers['content-type']).toMatch(/^application\/json/)
    expect(response.json()).toEqual([first, second])
    expect((await next()).json()).toEqual(before)
  })

  it('lists only previously reviewed cards for extra practice without changing training state', async () => {
    await importCards(first, second)
    const getPractice = () => trainingGet('/api/training/practice')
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
    expect((await next(dayStart)).json().stats).toMatchObject({ newCount: 2, reviewedTodayCount: 0 })
    expect(await claimLegacyProgress(db, 'learner@example.test')).toBe(2)
    expect(await claimLegacyProgress(db, 'learner@example.test')).toBe(0)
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
      expect(await db.select().from(userProgress)).toHaveLength(1)
      await db.delete(userProgress)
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
import { createHash, randomBytes } from 'node:crypto'
