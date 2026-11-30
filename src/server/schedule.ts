import type { Rating } from '../shared/training.js'

const DAY_MS = 86_400_000
const TEN_MINUTES_MS = 600_000

export function scheduleReview(previousIntervalMs: number, rating: Rating, now: number) {
  if (rating === 'again') {
    return { intervalMs: 0, nextReviewAt: now + TEN_MINUTES_MS }
  }

  const intervals = {
    hard: DAY_MS,
    good: previousIntervalMs === 0 ? DAY_MS : previousIntervalMs * 2,
    easy: previousIntervalMs === 0 ? 3 * DAY_MS : previousIntervalMs * 2.5,
  }
  const intervalMs = Math.round(intervals[rating])
  return { intervalMs, nextReviewAt: now + intervalMs }
}
