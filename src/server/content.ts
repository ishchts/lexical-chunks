import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { notInArray, sql } from 'drizzle-orm'
import type { Chunk } from '../shared/training.js'
import type { Database } from './database.js'
import { chunks } from './schema.js'

export const bundledContent = fileURLToPath(new URL('../../content/', import.meta.url))

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isChunk(value: unknown): value is Chunk {
  if (typeof value !== 'object' || value === null) return false
  const { id, ru, en, examples } = value as Partial<Chunk>
  return typeof id === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)
    && isNonBlank(ru) && isNonBlank(en)
    && Array.isArray(examples) && examples.length > 0 && examples.every(isNonBlank)
}

export function readContent(directory: string): Chunk[] {
  const files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort()
  const entries = new Map<string, Chunk>()

  for (const file of files) {
    let content: unknown
    try {
      content = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    } catch (error) {
      throw new Error(`Не удалось прочитать JSON: ${file}`, { cause: error })
    }
    if (!Array.isArray(content)) throw new Error(`${file}: ожидается массив карточек`)

    for (const [index, entry] of content.entries()) {
      if (!isChunk(entry)) throw new Error(`${file}: неверная карточка №${index + 1}`)
      if (entries.has(entry.id)) throw new Error(`${file}: повторяющийся ID «${entry.id}»`)
      const { id, ru, en, examples } = entry
      entries.set(id, { id, ru, en, examples })
    }
  }

  return [...entries.values()]
}

export async function seedContent(db: Database, directory = bundledContent) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${chunks} IN SHARE ROW EXCLUSIVE MODE`)
    if ((await tx.select({ id: chunks.id }).from(chunks).limit(1)).length > 0) return 0
    const cards = readContent(directory)
    if (cards.length === 0) throw new Error('Стартовый набор карточек пуст.')
    await tx.insert(chunks).values(cards)
    return cards.length
  })
}

export async function importContent(db: Database, directory: string, { syncActive = false } = {}) {
  const entries = readContent(directory)
  if (syncActive && entries.length === 0) {
    throw new Error('Нельзя заменить активный набор пустым импортом.')
  }

  await db.transaction(async (tx) => {
    for (const { id, ru, en, examples } of entries) {
      await tx.insert(chunks).values({ id, ru, en, examples }).onConflictDoUpdate({
        target: chunks.id,
        set: { ru, en, examples, ...(syncActive ? { active: true } : {}) },
      })
    }
    if (syncActive) {
      await tx.update(chunks).set({ active: false }).where(notInArray(chunks.id, entries.map(({ id }) => id)))
    }
  })

  return entries.length
}
