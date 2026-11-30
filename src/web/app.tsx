import { useEffect, useRef, useState } from 'react'
import { ratings, type Rating, type TrainingSnapshot, type TrainingState } from '../shared/training.js'
import { formatReviewDelay } from './format-review-delay.js'
import { createSession, recordReview } from './training-session.js'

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

function trainingUrl(path: 'next' | 'reviews'): string {
  const dayStart = new Date().setHours(0, 0, 0, 0)
  return `/api/training/${path}?dayStart=${dayStart}`
}

async function fetchNext(signal?: AbortSignal): Promise<TrainingSnapshot> {
  const response = await fetch(trainingUrl('next'), { signal })
  if (!response.ok) throw new Error('Failed to load next card')
  return response.json()
}

export function App() {
  const [training, setTraining] = useState<TrainingState>()
  const [session, setSession] = useState(() => createSession([]))
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const promptRef = useRef<HTMLHeadingElement>(null)
  const answerRef = useRef<HTMLHeadingElement>(null)
  const card = training?.card
  const total = session.initialIds.size
  const completed = session.reviewedIds.size

  useEffect(() => {
    const controller = new AbortController()
    fetchNext(controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return
        setTraining(snapshot)
        setSession(createSession(snapshot.queueIds))
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось загрузить карточку.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (revealed) answerRef.current?.focus()
    else if (training) promptRef.current?.focus()
  }, [revealed, training])

  async function refresh() {
    setBusy(true)
    setError('')
    try {
      const snapshot = await fetchNext()
      setTraining(snapshot)
      setSession((current) => current.initialIds.size ? current : createSession(snapshot.queueIds))
      setRevealed(false)
    } catch {
      setError('Не удалось обновить очередь.')
    } finally {
      setBusy(false)
    }
  }

  async function rate(rating: Rating) {
    if (!card || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(trainingUrl('reviews'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkId: card.id, rating }),
      })
      if (response.status === 409) {
        setTraining(await fetchNext())
      } else {
        if (!response.ok) throw new Error('Failed to save review')
        setTraining(await response.json())
        setSession((current) => recordReview(current, card.id))
      }
      setRevealed(false)
    } catch {
      setError('Не удалось завершить оценку. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-10 pb-12 sm:px-8 sm:pt-20">
      <h1 className="mb-6 text-lg font-semibold tracking-tight sm:mb-8" lang="en">
        Lexical Chunks
      </h1>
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
            <p className="mb-3 text-sm text-stone-600">Вспомните выражение по-английски</p>
            <h2 className="text-3xl leading-tight font-semibold tracking-tight sm:text-5xl"
                ref={promptRef} tabIndex={-1}>
              {card.ru}
            </h2>
            {revealed ? (
              <div className="mt-7 border-t border-stone-200 pt-5">
                <h3 className="text-2xl font-semibold text-green-900 sm:text-3xl"
                    lang="en" ref={answerRef} tabIndex={-1}>
                  {card.en}
                </h3>
                <ul className="mt-3 space-y-2 text-stone-700" lang="en">
                  {card.examples.map((example, index) => <li key={index}>{example}</li>)}
                </ul>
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
                        {formatReviewDelay(card.reviewDelaysMs[rating])}
                      </p>
                    </div>
                  ))}
                </div>
                {busy && <p className="mt-3 text-sm text-stone-600" role="status">Сохраняем…</p>}
              </div>
            ) : (
              <button className="primary mt-7" type="button" onClick={() => setRevealed(true)}>
                Показать ответ
              </button>
            )}
          </>
        ) : training ? (
          <>
            <h2 className="text-3xl font-semibold tracking-tight" ref={promptRef} tabIndex={-1}>
              {training.nextReviewAt === null ? 'Пока нет карточек' : 'Сейчас повторять нечего'}
            </h2>
            {training.nextReviewAt !== null && (
              <p className="mt-3 text-stone-700">
                Следующий повтор — {reviewDate.format(training.nextReviewAt)}.
              </p>
            )}
          </>
        ) : busy ? (
          <p role="status">Загружаем карточки…</p>
        ) : null}
        {error && <p className="mt-3 text-sm text-red-800" role="alert">{error}</p>}
        {!card && (training || error) && (
          <button className="primary mt-6" type="button" disabled={busy} onClick={() => void refresh()}>
            {busy ? 'Обновляем…' : 'Обновить'}
          </button>
        )}
      </section>
    </main>
  )
}
