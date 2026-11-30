import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const chunks = sqliteTable('chunks', {
  id: text('id').primaryKey(),
  ru: text('ru').notNull(),
  en: text('en').notNull(),
  examples: text('examples', { mode: 'json' }).$type<string[]>().notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
})

export const progress = sqliteTable('progress', {
  chunkId: text('chunk_id').primaryKey().references(() => chunks.id),
  intervalMs: integer('interval_ms').notNull(),
  nextReviewAt: integer('next_review_at').notNull(),
  lastReviewedAt: integer('last_reviewed_at'),
}, (table) => [index('progress_next_review_at').on(table.nextReviewAt)])
