import { afterEach, describe, expect, it, vi } from 'vitest'
import { guestCards, guestSnapshot } from '../src/web/guest-training.js'
import { guestTraining } from '../src/web/training-source.js'

describe('guest training', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('bundles unique card IDs and English expressions', () => {
    const expressions = guestCards.map(({ en }) => en.normalize('NFKC').toLowerCase().trim()
      .replaceAll('’', "'").replace(/[.!?…]+$/u, '').trim().replace(/\s+/gu, ' '))
    expect(new Set(guestCards.map(({ id }) => id)).size).toBe(guestCards.length)
    expect(new Set(expressions).size).toBe(guestCards.length)
  })

  it('trains from the bundled JSON and preserves browser progress without fetching data', async () => {
    const memory = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
    })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 12))

    const initial = await guestTraining.next()
    expect(initial.stats).toEqual({ totalCount: 109, newCount: 109, dueCount: 0, reviewedTodayCount: 0 })
    const id = initial.card!.id
    expect(initial.card!.reviewDelaysMs.again).toBe(10_000)
    const result = await guestTraining.rate(id, 'again')
    expect(result?.stats).toMatchObject({ newCount: 108, reviewedTodayCount: 1 })
    expect(await guestTraining.rate(id, 'good')).toBeNull()
    expect((await guestTraining.practice()).map(card => card.id)).toEqual([id])

    vi.advanceTimersByTime(10_000)
    const next = await guestTraining.next()
    expect(next.card?.id).toBe(id)
    expect(next.stats.dueCount).toBe(1)
    const stored = JSON.parse([...memory.values()][0])
    expect(guestSnapshot(guestCards, stored, Date.now())).toEqual(next)
    expect(fetch).not.toHaveBeenCalled()
  })
})
