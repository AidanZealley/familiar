import type {
  RequestKind,
  Spend,
  Tokens,
  UsageSummary,
} from '@familiar-ai/client'

/**
 * What the usage page shows of a `UsageSummary`: chart rows, breakdowns and
 * the figures on its tiles. Pure, so the page only draws them.
 */

/** The windows the page offers, in days. One is by the hour. */
export const WINDOWS = [1, 7, 30, 90] as const

/** What each kind of call is called. */
export const KIND_LABELS: Record<RequestKind, string> = {
  chat: 'Chat',
  job: 'Background job',
  memory: 'Memory',
  decision: 'Decision',
  proactive: 'Proactive',
}

/** The most series a chart colours; models past it fold into one. */
const MAX_SERIES = 8

/** cacheRead / (input + cacheRead + cacheWrite); null with no input. */
export const cacheHitRate = (
  tokens: Pick<Tokens, 'input' | 'cacheRead' | 'cacheWrite'>,
) => {
  const sent = tokens.input + tokens.cacheRead + tokens.cacheWrite
  return sent ? tokens.cacheRead / sent : null
}

/** A series' key in the chart's rows and its `ChartConfig`. */
export type SeriesKey = `m${number}` | 'other'

/** One model's line in the chart: what it's called and what it cost. */
export type ModelSeries = { key: SeriesKey; name: string; cost: number }

/** One bin of the chart: when, what each series cost, and its totals. */
export type CostRow = {
  start: number
  end: number
  total: number
  requests: number
  cacheHit: number | null
} & { [series in SeriesKey]?: number }

const sum = (spend: readonly Spend[], field: keyof Tokens | 'requests') =>
  spend.reduce((total, each) => total + each[field], 0)

const hitOf = (spend: readonly Spend[]) =>
  cacheHitRate({
    input: sum(spend, 'input'),
    cacheRead: sum(spend, 'cacheRead'),
    cacheWrite: sum(spend, 'cacheWrite'),
  })

/**
 * The summary's bins as rows with a column per model, and the models as
 * series. Series are in name order, so a model keeps its colour while the
 * window changes around it; with more than eight, the cheapest fold into
 * `Other`.
 */
export function costChart(summary: UsageSummary): {
  series: ModelSeries[]
  rows: CostRow[]
} {
  const costs = new Map<string, number>()
  for (const { spend } of summary.bins) {
    for (const each of spend) {
      costs.set(each.model, (costs.get(each.model) ?? 0) + each.cost)
    }
  }
  const byCost = [...costs].sort((a, b) => b[1] - a[1])
  const folded = byCost.length > MAX_SERIES
  const named = byCost.slice(0, folded ? MAX_SERIES - 1 : MAX_SERIES)
  const series: ModelSeries[] = named
    .map(([name, cost]) => ({ name, cost }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((each, i) => ({ ...each, key: `m${i}` as const }))
  if (folded) {
    series.push({
      key: 'other',
      name: 'Other',
      cost: byCost.slice(MAX_SERIES - 1).reduce((t, [, cost]) => t + cost, 0),
    })
  }
  const keyOf = (model: string) =>
    series.find((each) => each.name === model)?.key ?? 'other'

  const rows = summary.bins.map(({ start, end, spend }): CostRow => {
    const row: CostRow = {
      start,
      end,
      total: sum(spend, 'cost'),
      requests: sum(spend, 'requests'),
      cacheHit: hitOf(spend),
    }
    for (const each of spend) {
      const key = keyOf(each.model)
      row[key] = (row[key] ?? 0) + each.cost
    }
    return row
  })
  return { series, rows }
}

/**
 * The bin with the poorest cache hit rate, among those with enough
 * requests for the rate to mean something.
 */
export function worstCacheBin(summary: UsageSummary, minRequests = 5) {
  let worst: { start: number; cacheHit: number } | undefined
  for (const { start, spend } of summary.bins) {
    if (sum(spend, 'requests') < minRequests) {
      continue
    }
    const cacheHit = hitOf(spend)
    if (cacheHit !== null && (!worst || cacheHit < worst.cacheHit)) {
      worst = { start, cacheHit }
    }
  }
  return worst
}

/** One line of a breakdown: a Familiar's or a kind's share of the window. */
export type Share = {
  /** A Familiar's ID, or a kind. */
  key: number | RequestKind
  cost: number
  requests: number
  cacheHit: number | null
}

/** The window's spend by Familiar or by kind, the costliest first. */
export function breakdown(
  summary: UsageSummary,
  by: 'familiar' | 'kind',
): Share[] {
  const groups = new Map<Share['key'], Spend[]>()
  for (const { spend } of summary.bins) {
    for (const each of spend) {
      groups.set(each[by], [...(groups.get(each[by]) ?? []), each])
    }
  }
  return [...groups]
    .map(([key, spend]) => ({
      key,
      cost: sum(spend, 'cost'),
      requests: sum(spend, 'requests'),
      cacheHit: hitOf(spend),
    }))
    .sort((a, b) => b.cost - a.cost)
}
