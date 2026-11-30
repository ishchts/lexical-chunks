import { bigint, boolean, index, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core'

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

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
})

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
}, (table) => [index('sessions_expires_at').on(table.expiresAt)])

export const userProgress = pgTable('user_progress', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chunkId: text('chunk_id').notNull().references(() => chunks.id),
  intervalMs: bigint('interval_ms', { mode: 'number' }).notNull(),
  nextReviewAt: bigint('next_review_at', { mode: 'number' }).notNull(),
  lastReviewedAt: bigint('last_reviewed_at', { mode: 'number' }),
}, (table) => [
  primaryKey({ columns: [table.userId, table.chunkId] }),
  index('user_progress_user_next_review').on(table.userId, table.nextReviewAt),
])
