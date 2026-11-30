import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/server/app.js'
import { importContent } from '../src/server/content.js'
import { openDatabase } from '../src/server/database.js'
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
let db: ReturnType<typeof openDatabase>
let app: FastifyInstance
let now: number

function start() {
  db = openDatabase(join(directory, 'data', 'test.sqlite'))
  app = buildApp(db, () => now)
}

function importCards(...cards: Chunk[]) {
  writeFileSync(join(contentDirectory, 'cards.json'), JSON.stringify(cards))
  importContent(db, contentDirectory)
}

function next() {
  return app.inject({ method: 'GET', url: '/api/training/next' })
}

function review(chunkId: string, rating: Rating) {
  return app.inject({
    method: 'POST',
    url: '/api/training/reviews',
    payload: { chunkId, rating },
  })
}

beforeEach(() => {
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
  it('returns an empty queue when there is no content', async () => {
    const response = await next()
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ card: null, nextReviewAt: null })
  })

  it('returns the next new card with its translation and examples', async () => {
    importCards(second, first)

    const response = await next()
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ card: first, nextReviewAt: null })
  })

  it('saves a grade, advances to the next card, and reports the first future review', async () => {
    importCards(first, second)

    const response = await review(first.id, 'again')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ card: second, nextReviewAt: null })

    await review(second.id, 'good')
    expect((await next()).json()).toEqual({
      card: null,
      nextReviewAt: Date.UTC(2026, 0, 1, 0, 10),
    })
  })

  it('puts a due card ahead of a new card even when the new ID sorts first', async () => {
    importCards(first, second)
    await review(second.id, 'again')
    expect((await next()).json().card).toEqual(first)

    now = Date.UTC(2026, 0, 1, 0, 10)
    expect((await next()).json().card).toEqual(second)
  })

  it('rejects a duplicate review with 409 and retains the original schedule', async () => {
    importCards(first)
    await review(first.id, 'hard')

    now += 60_000
    const duplicate = await review(first.id, 'easy')
    expect(duplicate.statusCode).toBe(409)
    expect((await next()).json().nextReviewAt).toBe(Date.UTC(2026, 0, 2))
  })

  it('keeps progress after reimporting corrected content and reopening the database', async () => {
    importCards(first)
    await review(first.id, 'good')

    const corrected = { ...first, ru: 'Выяснить, узнать' }
    importCards(corrected)
    importCards(corrected)
    await app.close()
    start()

    expect((await next()).json()).toEqual({ card: null, nextReviewAt: Date.UTC(2026, 0, 2) })
    now = Date.UTC(2026, 0, 2)
    expect((await next()).json().card).toEqual(corrected)
    expect((await review(first.id, 'good')).json().nextReviewAt).toBe(Date.UTC(2026, 0, 4))
  })
})
