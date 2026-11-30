import { describe, expect, it } from 'vitest'
import { createSession, recordReview } from '../src/web/training-session.js'
import { formatReviewDelay } from '../src/web/format-review-delay.js'

describe('training progress', () => {
  it('counts unique reviews against the original queue', () => {
    const initial = createSession(['first', 'second'])
    const reviewed = recordReview(initial, 'first')
    const repeated = recordReview(reviewed, 'first')
    const outsideQueue = recordReview(repeated, 'became-due-later')
    const complete = recordReview(outsideQueue, 'second')

    expect(initial.reviewedIds.size).toBe(0)
    expect(repeated.reviewedIds.size).toBe(1)
    expect(outsideQueue.reviewedIds.size).toBe(1)
    expect(complete.reviewedIds.size).toBe(2)
    expect(complete.initialIds.size).toBe(2)
  })
})

describe('review delay labels', () => {
  it('preserves mixed units and fractional seconds', () => {
    expect(formatReviewDelay(600_000)).toBe('10 мин')
    expect(formatReviewDelay(648_000_000)).toBe('7 д 12 ч')
    expect(formatReviewDelay(1_500)).toBe('1 с 500 мс')
  })
})
