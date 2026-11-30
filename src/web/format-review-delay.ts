const units = [
  [86_400_000, 'д'],
  [3_600_000, 'ч'],
  [60_000, 'мин'],
  [1_000, 'с'],
  [1, 'мс'],
] as const

export function formatReviewDelay(delayMs: number): string {
  const parts: string[] = []
  let remaining = delayMs
  for (const [unitMs, label] of units) {
    const value = Math.floor(remaining / unitMs)
    if (value > 0) parts.push(`${value} ${label}`)
    remaining %= unitMs
  }
  return parts.join(' ')
}
