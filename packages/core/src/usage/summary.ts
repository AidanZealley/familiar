import { addDays, hourOn, localDay, localHourStart } from '../time.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { RequestKind, Tokens, UsageRequest } from './ledger.ts'

/** Calls' spend, with how many there were. */
export type Totals = Tokens & { requests: number }

/** What one Familiar spent on one model for one kind of call, in a bin. */
export type Spend = Totals & {
  familiar: FamiliarId
  kind: RequestKind
  provider: string
  model: string
}

/** A span of a window, `start` to `end` in ms, and what was spent in it. */
export type UsageBin = { start: number; end: number; spend: Spend[] }

/** A window's spend per bin and in all. */
export type WindowUsage = {
  /** Oldest first: hours for a one-day window, else days. */
  bins: UsageBin[]
  totals: Totals & {
    /** cacheRead / (input + cacheRead + cacheWrite); null with no input. */
    cacheHitRate: number | null
  }
}

const HOUR = 60 * 60 * 1000

export const NO_TOKENS: Tokens = {
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  cost: 0,
}

/** `into` with `tokens` added, each field times `sign`. */
export const addTokens = <T extends Tokens>(
  into: T,
  tokens: Tokens,
  sign = 1,
): T => ({
  ...into,
  input: into.input + sign * tokens.input,
  cacheRead: into.cacheRead + sign * tokens.cacheRead,
  cacheWrite: into.cacheWrite + sign * tokens.cacheWrite,
  output: into.output + sign * tokens.output,
  cost: into.cost + sign * tokens.cost,
})

/**
 * The spans of a `days`-day window ending `now`: the last 24 hours, by the
 * hour, for one day; else today and the days before it, by the day, each
 * from midnight in `timeZone`.
 */
export function spansOf(days: number, now: number, timeZone: string) {
  if (days === 1) {
    const last = localHourStart(now, timeZone)
    return Array.from({ length: 24 }, (_, i) => {
      const start = last - (23 - i) * HOUR
      return { start, end: start + HOUR }
    })
  }
  const today = localDay(now, timeZone)
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(today, i - days + 1)
    return {
      start: hourOn(day, 0, timeZone),
      end: hourOn(addDays(day, 1), 0, timeZone),
    }
  })
}

/** The index of the span `at` falls in, or -1 outside them all. */
function spanAt(spans: readonly { start: number; end: number }[], at: number) {
  let low = 0
  let high = spans.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (at < spans[middle]!.start) {
      high = middle - 1
    } else if (at >= spans[middle]!.end) {
      low = middle + 1
    } else {
      return middle
    }
  }
  return -1
}

/** What `requests` spent in each of `spans`, oldest first, and in all. */
export function summarize(
  requests: Iterable<UsageRequest>,
  spans: readonly { start: number; end: number }[],
): WindowUsage {
  const bins = spans.map(() => new Map<string, Spend>())
  let totals: Totals = { ...NO_TOKENS, requests: 0 }
  for (const request of requests) {
    const index = spanAt(spans, request.at)
    if (index < 0) {
      continue
    }
    const { familiar, kind, provider, model } = request
    const key = `${familiar} ${kind} ${provider}/${model}`
    const spend = bins[index]!.get(key) ?? {
      ...NO_TOKENS,
      requests: 0,
      familiar,
      kind,
      provider,
      model,
    }
    bins[index]!.set(key, {
      ...addTokens(spend, request),
      requests: spend.requests + 1,
    })
    totals = { ...addTokens(totals, request), requests: totals.requests + 1 }
  }
  const sent = totals.input + totals.cacheRead + totals.cacheWrite
  return {
    bins: spans.map((span, i) => ({ ...span, spend: [...bins[i]!.values()] })),
    totals: { ...totals, cacheHitRate: sent ? totals.cacheRead / sent : null },
  }
}
