import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchReviewQueue } from '../src/web/review-queue-watch.js'

function visibilityState() {
  return Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
}

describe('waiting for the next review', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 12))
  })

  afterEach(() => vi.useRealTimers())

  it('shows a countdown only in the final hour and checks at the due time', async () => {
    const check = vi.fn(async () => {})
    const countdown = vi.fn()
    const stop = watchReviewQueue(visibilityState(), Date.now() + 3_601_000, check, countdown)
    await vi.advanceTimersByTimeAsync(1000)
    expect(countdown).toHaveBeenLastCalledWith(null)

    await vi.advanceTimersByTimeAsync(3_599_000)
    expect(countdown).toHaveBeenLastCalledWith(1)
    expect(check).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(countdown).toHaveBeenLastCalledWith(0)
    expect(check).toHaveBeenCalledTimes(2)
    stop()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('rechecks immediately on return to the tab, even with no scheduled repeat', async () => {
    const tab = visibilityState()
    const check = vi.fn(async () => {})
    const stop = watchReviewQueue(tab, null, check, vi.fn())
    await vi.advanceTimersByTimeAsync(0)

    tab.visibilityState = 'hidden'
    tab.dispatchEvent(new Event('visibilitychange'))
    expect(check).toHaveBeenCalledTimes(1)

    tab.visibilityState = 'visible'
    tab.dispatchEvent(new Event('visibilitychange'))
    expect(check).toHaveBeenCalledTimes(2)
    stop()
    tab.dispatchEvent(new Event('visibilitychange'))
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('retries a failed request and refreshes daily counts at local midnight', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 23, 59, 50))
    const check = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Offline'))
    const stop = watchReviewQueue(visibilityState(), null, check, vi.fn())

    await vi.advanceTimersByTimeAsync(4999)
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(check).toHaveBeenCalledTimes(3)
    stop()
  })
})
