import { ratings, type Rating } from './training.js'

const DAY_MS = 86_400_000
const AGAIN_DELAY_MS = 10_000

export function scheduleReview(previousIntervalMs: number, rating: Rating, now: number) {
  if (rating === 'again') {
    return { intervalMs: 0, nextReviewAt: now + AGAIN_DELAY_MS }
  }

  const intervals = {
    hard: DAY_MS,
    good: previousIntervalMs === 0 ? DAY_MS : previousIntervalMs * 2,
    easy: previousIntervalMs === 0 ? 3 * DAY_MS : previousIntervalMs * 2.5,
  }
  const intervalMs = Math.round(intervals[rating])
  return { intervalMs, nextReviewAt: now + intervalMs }
}

export function reviewDelays(intervalMs: number, now: number): Record<Rating, number> {
  return Object.fromEntries(ratings.map(rating => [
    rating, scheduleReview(intervalMs, rating, now).nextReviewAt - now,
  ])) as Record<Rating, number>
}
