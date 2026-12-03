import { sql } from 'drizzle-orm'
import { bigint, boolean, check, index, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { EnglishLevel } from '../shared/calls.js'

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
  nickname: text('nickname'),
  englishLevel: text('english_level').$type<EnglishLevel>(),
}, table => [
  uniqueIndex('users_nickname_unique').on(sql`lower(${table.nickname})`),
  check('users_nickname_valid', sql`${table.nickname} IS NULL OR ${table.nickname} ~ '^[A-Za-z0-9_]{3,24}$'`),
  check('users_english_level_valid', sql`${table.englishLevel} IS NULL OR ${table.englishLevel} IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')`),
])

export const userBlocks = pgTable('user_blocks', {
  blockerId: uuid('blocker_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  blockedId: uuid('blocked_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
}, table => [
  primaryKey({ columns: [table.blockerId, table.blockedId] }),
  index('user_blocks_blocked_id').on(table.blockedId),
  check('user_blocks_not_self', sql`${table.blockerId} <> ${table.blockedId}`),
])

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
