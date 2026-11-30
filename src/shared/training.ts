export const ratings = ['again', 'hard', 'good', 'easy'] as const
export type Rating = (typeof ratings)[number]

export type Chunk = {
  id: string
  ru: string
  en: string
  examples: string[]
}

export type TrainingState =
  | { card: Chunk; nextReviewAt: null }
  | { card: null; nextReviewAt: number | null }
