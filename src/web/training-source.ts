import type { Chunk, Rating, TrainingSnapshot, TrainingState } from '../shared/training.js'
import { guestCards, guestSnapshot, readGuestProgress, reviewGuestCard } from './guest-training.js'

export type TrainingSource = {
  next: (signal?: AbortSignal) => Promise<TrainingSnapshot>
  practice: () => Promise<Chunk[]>
  rate: (id: string, rating: Rating) => Promise<TrainingState | null>
}

export class SessionExpired extends Error {}

function trainingUrl(path: 'next' | 'reviews'): string {
  return `/api/training/${path}?dayStart=${new Date().setHours(0, 0, 0, 0)}`
}

async function checked<T>(response: Response): Promise<T> {
  if (response.status === 401) throw new SessionExpired()
  if (!response.ok) throw new Error('Training request failed')
  return response.json()
}

export const accountTraining: TrainingSource = {
  next: async signal => checked(await fetch(trainingUrl('next'), { signal })),
  practice: async () => checked(await fetch('/api/training/practice')),
  rate: async (chunkId, rating) => {
    const response = await fetch(trainingUrl('reviews'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunkId, rating }),
    })
    return response.status === 409 ? null : checked<TrainingState>(response)
  },
}

export const guestTraining: TrainingSource = {
  next: async () => guestSnapshot(guestCards, readGuestProgress(), Date.now()),
  practice: async () => {
    const seen = new Set(readGuestProgress().map(({ chunkId }) => chunkId))
    return guestCards.filter(({ id }) => seen.has(id))
  },
  rate: async (id, rating) => reviewGuestCard(id, rating, Date.now()),
}

export function exportGuestCards() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(guestCards)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'lexical-chunks.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
