const HOUR_MS = 3_600_000
const RETRY_MS = 5_000
const MAX_TIMEOUT_MS = 2_147_483_647

export function watchReviewQueue(
  visibility: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
  nextReviewAt: number | null,
  checkQueue: () => Promise<void>,
  showCountdown: (seconds: number | null) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let checking = false
  let stopped = false
  let retryAt = Infinity
  let dayEnd = new Date().setHours(24, 0, 0, 0)

  function schedule() {
    clearTimeout(timer)
    if (stopped || visibility.visibilityState === 'hidden') return

    const now = Date.now()
    const remaining = (nextReviewAt ?? Infinity) - now
    showCountdown(remaining < HOUR_MS ? Math.ceil(Math.max(0, remaining) / 1000) : null)
    const dueAt = remaining <= 0 ? (retryAt === Infinity ? now : retryAt) : nextReviewAt ?? Infinity
    const checkAt = checking ? Infinity : Math.min(dueAt, retryAt, dayEnd)
    const tickAt = remaining <= 0 ? Infinity : now + (
      remaining < HOUR_MS ? remaining % 1000 || 1000 : remaining - HOUR_MS + 1
    )
    const delay = Math.max(0, Math.min(tickAt, checkAt) - now)
    if (Number.isFinite(delay)) {
      const run = checkAt <= tickAt && delay <= MAX_TIMEOUT_MS ? check : schedule
      timer = setTimeout(run, Math.min(delay, MAX_TIMEOUT_MS))
    }
  }

  async function check() {
    if (checking || stopped || visibility.visibilityState === 'hidden') return
    checking = true
    const checkedAt = Date.now()
    schedule()
    try {
      await checkQueue()
      retryAt = nextReviewAt !== null && checkedAt >= nextReviewAt ? Date.now() + RETRY_MS : Infinity
    } catch {
      retryAt = Date.now() + RETRY_MS
    } finally {
      checking = false
      dayEnd = new Date().setHours(24, 0, 0, 0)
      schedule()
    }
  }

  function handleVisibility() {
    schedule()
    if (visibility.visibilityState === 'visible') void check()
  }

  visibility.addEventListener('visibilitychange', handleVisibility)
  handleVisibility()
  return () => {
    stopped = true
    clearTimeout(timer)
    visibility.removeEventListener('visibilitychange', handleVisibility)
  }
}
