type TrainingSession = {
  initialIds: ReadonlySet<string>
  reviewedIds: ReadonlySet<string>
}

export function createSession(queueIds: string[]): TrainingSession {
  return { initialIds: new Set(queueIds), reviewedIds: new Set() }
}

export function recordReview(session: TrainingSession, chunkId: string): TrainingSession {
  if (!session.initialIds.has(chunkId) || session.reviewedIds.has(chunkId)) return session
  return { ...session, reviewedIds: new Set([...session.reviewedIds, chunkId]) }
}
