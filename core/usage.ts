export const USAGE_OPTIONS = ['Reduce token usage', 'Halt and resume at reset', 'Stop and wait for instructions']
export const RESET_OPTIONS = ['Resume where it stopped', 'Wait for my instructions']

export const ANSWERS = 'usage-answers'
export const FOLLOW_MS = 30_000

export function usage_label(kind: string): string {
  if (kind === 'five_hour') return 'Session'
  if (kind === 'seven_day') return 'Weekly'
  if (kind === 'spend_limit') return 'Spend limit'

  const model = kind.match(/^seven_day_(\w+)$/)?.[1]
  if (model !== undefined) return `Weekly ${model[0]?.toUpperCase() ?? ''}${model.slice(1)}`

  return kind.replace(/_/g, ' ')
}

// session first, then weekly, then the per-model and other windows
export function usage_order(kind: string): number {
  return kind === 'five_hour' ? 0 : kind === 'seven_day' ? 1 : 2
}

export function until(resetsAt: string | undefined, now: number): string {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt)

  if (Number.isNaN(at)) return ''

  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)

  return days > 0 ? `resets in ${days}d ${hours}h` : hours > 0 ? `resets in ${hours}h ${minutes % 60}m` : `resets in ${minutes}m`
}
