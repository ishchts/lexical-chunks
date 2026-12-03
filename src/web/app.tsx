import { useCallback, useEffect, useRef, useState } from 'react'
import { ratings, type Account, type Chunk, type Rating, type TrainingSnapshot, type TrainingState } from '../shared/training.js'
import { formatReviewDelay } from './format-review-delay.js'
import { watchReviewQueue } from './review-queue-watch.js'
import { SpeechButton } from './speech-button.js'
import { createSession, recordReview } from './training-session.js'
import { accountTraining, exportGuestCards, guestTraining, SessionExpired } from './training-source.js'
import { useSpeechSynthesis } from './use-speech-synthesis.js'
import { Partners } from './partners.js'

const ratingStyles = {
  again: { label: 'Не помню', tone: 'red' },
  hard: { label: 'Сложно', tone: 'amber' },
  good: { label: 'Помню', tone: 'green' },
  easy: { label: 'Легко', tone: 'blue' },
} as const

const statLabels = [
  ['totalCount', 'Всего выражений', 'stone'],
  ['newCount', 'Новые', 'blue'],
  ['dueCount', 'На повторение', 'amber'],
  ['reviewedTodayCount', 'Пройдено сегодня', 'green'],
] as const

const reviewDate = new Intl.DateTimeFormat('ru', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

export function App() {
  const [account, setAccount] = useState<Account | null>()
  const clearAccount = useCallback(() => setAccount(null), [])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/auth/session', { signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).user as Account | null : null)
      .then(user => { if (!controller.signal.aborted) setAccount(user) })
      .catch(() => { if (!controller.signal.aborted) clearAccount() })
    return () => controller.abort()
  }, [clearAccount])

  if (account === undefined) {
    return <main className="mx-auto max-w-3xl px-4 pt-10 sm:px-8 sm:pt-20">
      <p role="status">Загружаем тренировку…</p>
    </main>
  }
  return <Training key={account?.id ?? 'guest'} account={account} clearAccount={clearAccount} />
}

function Training({ account, clearAccount }: { account: Account | null; clearAccount: () => void }) {
  const source = account ? accountTraining : guestTraining
  const [training, setTraining] = useState<TrainingState>()
  const [session, setSession] = useState(() => createSession([]))
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [queueFailed, setQueueFailed] = useState(false)
  const [startingPractice, setStartingPractice] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [practice, setPractice] = useState<{ cards: Chunk[]; index: number } | null>(null)
  const speech = useSpeechSynthesis()
  const stopSpeech = speech.stop
  const [speechLocked, setSpeechLocked] = useState(false)
  const lockSpeech = useCallback((locked: boolean) => {
    if (locked) stopSpeech()
    setSpeechLocked(locked)
  }, [stopSpeech])
  const promptRef = useRef<HTMLHeadingElement>(null)
  const answerRef = useRef<HTMLHeadingElement>(null)
  const scheduledCard = training?.card
  const scheduledId = scheduledCard?.id
  const card = practice ? practice.cards[practice.index] : scheduledCard
  const hasTraining = training !== undefined
  const waiting = scheduledCard === null && !practice && !startingPractice
  const nextReviewAt = training?.nextReviewAt ?? null
  const total = session.initialIds.size
  const completed = session.reviewedIds.size

  const startQueue = useCallback((snapshot: TrainingSnapshot) => {
    setTraining(snapshot)
    if (snapshot.card) {
      setSession(createSession(snapshot.queueIds))
      setRevealed(false)
      setError('')
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    source.next(controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return
        startQueue(snapshot)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof SessionExpired) clearAccount()
        else setError('Не удалось загрузить карточку.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [loadAttempt, startQueue, source, clearAccount])

  useEffect(() => {
    if (!waiting) return
    const controller = new AbortController()
    const stopWatching = watchReviewQueue(document, nextReviewAt, async () => {
      try {
        const snapshot = await source.next(controller.signal)
        if (controller.signal.aborted) return
        startQueue(snapshot)
        setQueueFailed(false)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof SessionExpired) {
          clearAccount()
          return
        }
        setQueueFailed(true)
        throw error
      }
    }, setCountdown)
    return () => {
      stopWatching()
      controller.abort()
    }
  }, [waiting, nextReviewAt, startQueue, source, clearAccount])

  useEffect(() => {
    if (!account || !scheduledId || busy || practice) return
    let controller: AbortController | undefined
    function refresh() {
      if (document.visibilityState !== 'visible') return
      controller?.abort()
      const current = new AbortController()
      controller = current
      source.next(current.signal).then(snapshot => {
        if (current.signal.aborted) return
        if (snapshot.card?.id !== scheduledId) {
          stopSpeech()
          setRevealed(false)
        }
        setTraining(snapshot)
      }).catch((error: unknown) => {
        if (!current.signal.aborted && error instanceof SessionExpired) clearAccount()
      })
    }
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller?.abort()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [account, scheduledId, busy, practice, source, clearAccount, stopSpeech])

  useEffect(() => {
    if (revealed) answerRef.current?.focus()
    else if (hasTraining) promptRef.current?.focus()
  }, [revealed, card, hasTraining])

  async function startPractice() {
    if (!waiting) return
    setStartingPractice(true)
    setError('')
    try {
      const cards = await source.practice()
      if (cards.length === 0) {
        setError('Пока нет выражений для дополнительной тренировки.')
        return
      }
      setPractice({ cards, index: 0 })
      setRevealed(false)
    } catch (error) {
      if (error instanceof SessionExpired) clearAccount()
      else setError('Не удалось загрузить дополнительную тренировку.')
    } finally {
      setStartingPractice(false)
    }
  }

  function movePractice(finish: boolean) {
    speech.stop()
    setRevealed(false)
    setPractice((current) => finish || !current
      ? null
      : { ...current, index: (current.index + 1) % current.cards.length })
  }

  async function rate(rating: Rating) {
    if (!scheduledCard || practice || busy) return
    speech.stop()
    setBusy(true)
    setError('')
    try {
      const snapshot = await source.rate(scheduledCard.id, rating)
      if (snapshot === null) {
        setTraining(await source.next())
      } else {
        setTraining(snapshot)
        setSession((current) => recordReview(current, scheduledCard.id))
      }
      setRevealed(false)
    } catch (error) {
      if (error instanceof SessionExpired) clearAccount()
      else setError('Не удалось завершить оценку. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    setSigningOut(true)
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' })
      if (!response.ok) throw new Error('Sign out failed')
      clearAccount()
    } catch {
      setError('Не удалось выйти. Попробуйте ещё раз.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-10 pb-12 sm:px-8 sm:pt-20">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 sm:mb-8">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight" lang="en">Lexical Chunks</h1>
          <p className="truncate text-xs text-stone-600">{account?.email ?? 'Гостевой режим'}</p>
        </div>
        <nav aria-label="Аккаунт и экспорт" className="flex flex-wrap items-center gap-2">
          {account ? (
            <>
              <a className="secondary inline-flex items-center text-sm" href="/api/training/export" download>
                Экспорт JSON
              </a>
              <button type="button" className="secondary text-sm" disabled={signingOut} onClick={() => void signOut()}>
                Выйти
              </button>
            </>
          ) : (
            <>
              <button type="button" className="secondary text-sm" onClick={exportGuestCards}>Экспорт JSON</button>
              <a href="/login" className="secondary inline-flex items-center text-sm">Войти</a>
              <a href="/register" className="primary inline-flex items-center text-sm">Регистрация</a>
            </>
          )}
        </nav>
      </header>
      {account && <Partners sessionExpired={clearAccount} speechLock={lockSpeech} />}
      {training && (
        <div className="mb-5">
          <dl className="grid grid-cols-2 gap-2 border-b border-stone-200 pb-4 sm:grid-cols-4 sm:gap-6">
            {statLabels.map(([key, label, tone]) => (
              <div key={key} data-tone={tone}
                   className="training-stat flex min-w-0 flex-col justify-between gap-1 rounded-lg px-2 py-2.5 sm:px-3">
                <dt className="text-xs break-words sm:text-sm">{label}</dt>
                <dd className="text-2xl leading-none font-semibold tabular-nums">
                  {training.stats[key]}
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 flex items-baseline justify-between gap-2 text-sm">
            <span id="training-progress">Прогресс тренировки</span>
            <span className="text-stone-700 tabular-nums">{completed} из {total}</span>
          </div>
          <progress className="mt-2 block h-1.5 w-full" max={total || 1} value={completed}
                    aria-labelledby="training-progress" aria-valuetext={`${completed} из ${total}`} />
        </div>
      )}
      <section
        className="rounded-2xl border border-stone-200 bg-white px-5 py-7 shadow-sm sm:p-10"
        aria-label="Карточка тренировки"
      >
        {card ? (
          <>
            <p className="mb-3 text-sm text-stone-600">
              {practice ? 'Дополнительная тренировка' : 'Вспомните выражение по-английски'}
            </p>
            <h2 className="text-3xl leading-tight font-semibold tracking-tight sm:text-5xl"
                ref={promptRef} tabIndex={-1}>
              {card.ru}
            </h2>
            {revealed ? (
              <div className="mt-7 border-t border-stone-200 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <h3 className="text-2xl font-semibold text-green-900 sm:text-3xl"
                        lang="en-US" ref={answerRef} tabIndex={-1}>
                      {card.en}
                    </h3>
                    {speech.supported && (
                      <SpeechButton label="Озвучить выражение" active={speech.activeId === 'expression'}
                                    disabled={busy || speechLocked} onClick={() => speech.speak('expression', card.en)} />
                    )}
                  </div>
                  {speech.supported && (
                    <label className="flex items-center gap-2 text-xs text-stone-700">
                      Скорость
                      <select className="min-h-9 rounded-md border border-stone-300 bg-white px-2 text-sm"
                              value={speech.rate} disabled={busy || speechLocked}
                              onChange={(event) => speech.setRate(event.target.value === '0.75' ? 0.75 : 1)}>
                        <option value={0.75}>0.75×</option>
                        <option value={1}>1×</option>
                      </select>
                    </label>
                  )}
                </div>
                <ul className="mt-3 space-y-2 text-stone-700" lang="en">
                  {card.examples.map((example, index) => (
                    <li className="flex items-center gap-2" key={index}>
                      <span>{example}</span>
                      {speech.supported && (
                        <SpeechButton label={`Озвучить пример ${index + 1}`} active={speech.activeId === `example-${index}`}
                                      disabled={busy || speechLocked} onClick={() => speech.speak(`example-${index}`, example)} />
                      )}
                    </li>
                  ))}
                </ul>
                {!speech.supported && (
                  <p className="mt-3 text-sm text-stone-600">Браузер не поддерживает озвучивание.</p>
                )}
                {speech.failed && (
                  <p className="mt-3 text-sm text-red-800" role="status">Не удалось воспроизвести озвучивание.</p>
                )}
                {!practice && scheduledCard && (
                  <>
                    <p id="rating-question" className="mt-7 font-medium">
                      Насколько хорошо вы вспомнили выражение?
                    </p>
                    <p id="rating-help" className="mt-1 text-sm text-stone-600">
                      От вашей оценки зависит время следующего повторения
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"
                         role="group" aria-labelledby="rating-question" aria-describedby="rating-help">
                      {ratings.map((rating) => (
                        <div className="min-w-0 text-center" key={rating}>
                          <button className="rating w-full" data-tone={ratingStyles[rating].tone}
                                  type="button" disabled={busy}
                                  aria-describedby={`rating-delay-${rating}`} onClick={() => void rate(rating)}>
                            {ratingStyles[rating].label}
                          </button>
                          <p id={`rating-delay-${rating}`} className="mt-1 text-xs text-stone-700">
                            {formatReviewDelay(scheduledCard.reviewDelaysMs[rating])}
                          </p>
                        </div>
                      ))}
                    </div>
                    {busy && <p className="mt-3 text-sm text-stone-600" role="status">Сохраняем…</p>}
                  </>
                )}
              </div>
            ) : (
              <button className="primary mt-7" type="button" onClick={() => setRevealed(true)}>
                Показать ответ
              </button>
            )}
            {practice && (
              <div className="mt-5 flex flex-wrap gap-2">
                {revealed && (
                  <button className="primary" type="button" onClick={() => movePractice(false)}>
                    Следующее выражение
                  </button>
                )}
                <button className="secondary" type="button" onClick={() => movePractice(true)}>
                  Завершить тренировку
                </button>
              </div>
            )}
          </>
        ) : training ? (
          <>
            <h2 className="text-3xl font-semibold tracking-tight" ref={promptRef} tabIndex={-1}>
              Тренировка завершена!
            </h2>
            <p className="mt-3 text-stone-700">
              Пройдено сегодня: {training.stats.reviewedTodayCount}
            </p>
            {nextReviewAt === null ? (
              <p className="mt-2 text-stone-700">Повторения пока не запланированы.</p>
            ) : (
              <>
                <p className="mt-2 text-stone-700">
                  Следующий повтор — <time dateTime={new Date(nextReviewAt).toISOString()}>
                    {reviewDate.format(nextReviewAt)}
                  </time>.
                </p>
                {countdown !== null && (
                  <p role="timer" className="mt-1 text-sm text-stone-700 tabular-nums">
                    До повтора {Math.floor(countdown / 60)}:{String(countdown % 60).padStart(2, '0')}
                  </p>
                )}
                <button className="primary mt-6" type="button" disabled={startingPractice}
                        onClick={() => void startPractice()}>
                  Дополнительная тренировка
                </button>
              </>
            )}
            {queueFailed && (
              <p className="mt-3 text-stone-700">
                Не удалось проверить очередь. Попробуем снова.
              </p>
            )}
          </>
        ) : busy ? (
          <p role="status">Загружаем карточки…</p>
        ) : null}
        {error && <p className="mt-3 text-sm text-red-800" role="alert">{error}</p>}
        {!training && error && (
          <button className="primary mt-6" type="button" onClick={() => {
            setError('')
            setBusy(true)
            setLoadAttempt((attempt) => attempt + 1)
          }}>
            Попробовать снова
          </button>
        )}
      </section>
    </main>
  )
}
