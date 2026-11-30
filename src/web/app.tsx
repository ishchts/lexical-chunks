import { useEffect, useRef, useState } from 'react'
import { ratings, type Rating, type TrainingState } from '../shared/training.js'

const ratingLabels: Record<Rating, string> = {
  again: 'Again',
  hard: 'Hard',
  good: 'Good',
  easy: 'Easy',
}

const reviewDate = new Intl.DateTimeFormat('ru', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

async function fetchNext(signal?: AbortSignal): Promise<TrainingState> {
  const response = await fetch('/api/training/next', { signal })
  if (!response.ok) throw new Error('Failed to load next card')
  return response.json()
}

export function App() {
  const [training, setTraining] = useState<TrainingState>()
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const promptRef = useRef<HTMLHeadingElement>(null)
  const answerRef = useRef<HTMLHeadingElement>(null)
  const card = training?.card

  useEffect(() => {
    const controller = new AbortController()
    fetchNext(controller.signal)
      .then(setTraining)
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
      setTraining(await fetchNext())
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
      const response = await fetch('/api/training/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkId: card.id, rating }),
      })
      if (!response.ok && response.status !== 409) {
        throw new Error('Failed to save review')
      }
      const next = response.status === 409 ? await fetchNext() : await response.json()
      setTraining(next)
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
                <div className="mt-7 grid grid-cols-2 gap-2 sm:grid-cols-4"
                     role="group" aria-label="Оценка ответа">
                  {ratings.map((rating) => (
                    <button className="rating" type="button" key={rating} lang="en"
                            disabled={busy} onClick={() => void rate(rating)}>
                      {ratingLabels[rating]}
                    </button>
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
