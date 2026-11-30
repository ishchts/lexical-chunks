export const ratings = ['again', 'hard', 'good', 'easy'] as const
export type Rating = (typeof ratings)[number]

export type Chunk = {
  id: string
  ru: string
  en: string
  examples: string[]
}

export type ReviewProgress = {
  chunkId: string
  intervalMs: number
  nextReviewAt: number
  lastReviewedAt: number
}

export type Account = { id: string; email: string }

export type TrainingStats = {
  totalCount: number
  newCount: number
  dueCount: number
  reviewedTodayCount: number
}

export type TrainingState = { stats: TrainingStats } & (
  | { card: Chunk & { reviewDelaysMs: Record<Rating, number> }; nextReviewAt: null }
  | { card: null; nextReviewAt: number | null }
)

export type TrainingSnapshot = TrainingState & { queueIds: string[] }
