import { bigint, boolean, index, jsonb, pgTable, text } from 'drizzle-orm/pg-core'

export const chunks = pgTable('chunks', {
  id: text('id').primaryKey(),
  ru: text('ru').notNull(),
  en: text('en').notNull(),
  examples: jsonb('examples').$type<string[]>().notNull(),
  active: boolean('active').notNull().default(true),
})

export const progress = pgTable('progress', {
  chunkId: text('chunk_id').primaryKey().references(() => chunks.id),
  intervalMs: bigint('interval_ms', { mode: 'number' }).notNull(),
  nextReviewAt: bigint('next_review_at', { mode: 'number' }).notNull(),
  lastReviewedAt: bigint('last_reviewed_at', { mode: 'number' }),
}, (table) => [index('progress_next_review_at').on(table.nextReviewAt)])
