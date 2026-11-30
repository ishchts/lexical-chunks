import { describe, expect, it } from 'vitest'
import { scheduleReview } from '../src/server/schedule.js'

const now = Date.UTC(2026, 0, 1)

describe('scheduleReview', () => {
  it('resets the interval and schedules Again in 10 seconds', () => {
    expect(scheduleReview(345_600_000, 'again', now)).toEqual({
      intervalMs: 0,
      nextReviewAt: Date.UTC(2026, 0, 1, 0, 0, 10),
    })
  })

  it('sets Hard to one day regardless of the previous interval', () => {
    expect(scheduleReview(345_600_000, 'hard', now)).toEqual({
      intervalMs: 86_400_000,
      nextReviewAt: Date.UTC(2026, 0, 2),
    })
  })

  it('starts Good at one day and doubles an existing interval', () => {
    expect(scheduleReview(0, 'good', now)).toEqual({
      intervalMs: 86_400_000,
      nextReviewAt: Date.UTC(2026, 0, 2),
    })
    expect(scheduleReview(86_400_000, 'good', now)).toEqual({
      intervalMs: 172_800_000,
      nextReviewAt: Date.UTC(2026, 0, 3),
    })
  })

  it('starts Easy at three days and multiplies an existing interval by 2.5', () => {
    expect(scheduleReview(0, 'easy', now)).toEqual({
      intervalMs: 259_200_000,
      nextReviewAt: Date.UTC(2026, 0, 4),
    })
    expect(scheduleReview(259_200_000, 'easy', now)).toEqual({
      intervalMs: 648_000_000,
      nextReviewAt: Date.UTC(2026, 0, 8, 12),
    })
  })

  it('uses the initial interval for Good or Easy after Again', () => {
    const reset = scheduleReview(648_000_000, 'again', now)
    expect(scheduleReview(reset.intervalMs, 'good', reset.nextReviewAt).nextReviewAt)
      .toBe(Date.UTC(2026, 0, 2, 0, 0, 10))
    expect(scheduleReview(reset.intervalMs, 'easy', reset.nextReviewAt).nextReviewAt)
      .toBe(Date.UTC(2026, 0, 4, 0, 0, 10))
  })

  it('rounds a fractional interval to the nearest millisecond', () => {
    expect(scheduleReview(86_400_001, 'easy', now)).toEqual({
      intervalMs: 216_000_003,
      nextReviewAt: now + 216_000_003,
    })
  })
})
