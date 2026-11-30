import { reviewDelays, scheduleReview } from '../shared/schedule.js'
import type { Chunk, Rating, ReviewProgress, TrainingSnapshot } from '../shared/training.js'

const storageKey = 'lexical-chunks:guest:v1'
const packs = import.meta.glob<Chunk[]>('../../content/*.json', { eager: true, import: 'default' })
const compareIds = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
export const guestCards = Object.values(packs).flat().sort((a, b) => compareIds(a.id, b.id))

let cached: ReviewProgress[] = []
let storageFailed = false

function isProgress(value: unknown): value is ReviewProgress {
  if (!value || typeof value !== 'object') return false
  const { chunkId, intervalMs, nextReviewAt, lastReviewedAt } = value as Partial<ReviewProgress>
  return typeof chunkId === 'string' && guestCards.some(card => card.id === chunkId)
    && [intervalMs, nextReviewAt, lastReviewedAt].every(time =>
      typeof time === 'number' && Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000)
}

export function readGuestProgress(): ReviewProgress[] {
  if (!storageFailed) {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
      cached = Array.isArray(raw) ? raw.filter(isProgress) : []
    } catch {
      storageFailed = true
    }
  }
  return cached
}

function saveGuestProgress(reviews: ReviewProgress[]) {
  cached = reviews
  if (storageFailed) return
  try {
    localStorage.setItem(storageKey, JSON.stringify(reviews))
  } catch {
    storageFailed = true
  }
}

export function guestSnapshot(cards: Chunk[], reviews: ReviewProgress[], now: number): TrainingSnapshot {
  const previous = new Map(reviews.map(review => [review.chunkId, review]))
  const dayStart = new Date(now).setHours(0, 0, 0, 0)
  const ordered = [...cards].sort((a, b) => compareIds(a.id, b.id))
  const fresh: Chunk[] = []
  const due: { card: Chunk; review: ReviewProgress }[] = []
  let nextReviewAt: number | null = null
  let reviewedTodayCount = 0

  for (const card of ordered) {
    const review = previous.get(card.id)
    if (!review) {
      fresh.push(card)
      continue
    }
    if (review.lastReviewedAt >= dayStart && review.lastReviewedAt <= now) reviewedTodayCount++
    if (review.nextReviewAt <= now) due.push({ card, review })
    else nextReviewAt = Math.min(nextReviewAt ?? Infinity, review.nextReviewAt)
  }

  due.sort((a, b) => a.review.nextReviewAt - b.review.nextReviewAt || compareIds(a.card.id, b.card.id))
  const card = due[0]?.card ?? fresh[0]
  const stats = { totalCount: cards.length, newCount: fresh.length, dueCount: due.length, reviewedTodayCount }
  const queueIds = [...due.map(({ card }) => card.id), ...fresh.map(({ id }) => id)].sort(compareIds)
  return card
    ? { card: { ...card, reviewDelaysMs: reviewDelays(previous.get(card.id)?.intervalMs ?? 0, now) },
        nextReviewAt: null, stats, queueIds }
    : { card: null, nextReviewAt, stats, queueIds }
}

export function reviewGuestCard(chunkId: string, rating: Rating, now: number) {
  const reviews = readGuestProgress()
  const previous = reviews.find(review => review.chunkId === chunkId)
  if (!guestCards.some(card => card.id === chunkId) || (previous && previous.nextReviewAt > now)) return null
  const updated = [
    ...reviews.filter(review => review.chunkId !== chunkId),
    { chunkId, ...scheduleReview(previous?.intervalMs ?? 0, rating, now), lastReviewedAt: now },
  ]
  saveGuestProgress(updated)
  return guestSnapshot(guestCards, updated, now)
}
