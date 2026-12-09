import type { Spend, UsageSummary } from '@familiar-ai/client'
import { describe, expect, it } from 'vitest'
import { extrasOf } from './context'
import { breakdown, costChart, worstCacheBin } from './usage'

const spend = (
  model: string,
  cost: number,
  extra: Record<string, unknown> = {},
): Spend =>
  ({
    familiar: 1,
    kind: 'chat',
    provider: 'p',
    model,
    input: 10,
    cacheRead: 90,
    cacheWrite: 0,
    output: 5,
    cost,
    requests: 6,
    ...extra,
  }) as Spend

const summary = (...bins: Spend[][]): UsageSummary =>
  ({
    days: bins.length,
    bins: bins.map((each, i) => ({ start: i, end: i + 1, spend: each })),
  }) as UsageSummary

describe('costChart', () => {
  it('gives each model a column, coloured by name so a window keeps them', () => {
    const { series, rows } = costChart(
      summary([spend('b', 2), spend('a', 1)], [spend('b', 3)]),
    )
    expect(series.map(({ key, name }) => [key, name])).toEqual([
      ['m0', 'a'],
      ['m1', 'b'],
    ])
    expect(rows.map(({ m0, m1, total }) => [m0, m1, total])).toEqual([
      [1, 2, 3],
      [undefined, 3, 3],
    ])
  })

  it('folds the cheapest models past eight into Other', () => {
    const models = Array.from({ length: 10 }, (_, i) => `model-${i}`)
    const { series, rows } = costChart(
      summary(models.map((model, i) => spend(model, 10 - i))),
    )
    expect(series).toHaveLength(8)
    expect(series.at(-1)).toMatchObject({ key: 'other', cost: 3 + 2 + 1 })
    expect(rows[0]!.other).toBe(6)
  })
})

describe('worstCacheBin', () => {
  it('skips bins with too few requests to mean anything', () => {
    const cold = { cacheRead: 0, input: 100 }
    expect(
      worstCacheBin(
        summary(
          [spend('a', 1)],
          [spend('a', 1, { ...cold, requests: 2 })],
          [spend('a', 1, { ...cold, requests: 8 })],
        ),
      ),
    ).toEqual({ start: 2, cacheHit: 0 })
    expect(worstCacheBin(summary([spend('a', 1, { requests: 1 })]))).toBe(
      undefined,
    )
  })
})

describe('breakdown', () => {
  it('sums a Familiar or kind across bins, costliest first', () => {
    const bins = summary(
      [spend('a', 1, { familiar: 1 }), spend('a', 5, { familiar: 2 })],
      [spend('a', 2, { familiar: 1, kind: 'memory' })],
    )
    expect(
      breakdown(bins, 'familiar').map(({ key, cost, requests }) => [
        key,
        cost,
        requests,
      ]),
    ).toEqual([
      [2, 5, 6],
      [1, 3, 12],
    ])
    expect(breakdown(bins, 'kind').map(({ key }) => key)).toEqual([
      'chat',
      'memory',
    ])
  })
})

describe('extrasOf', () => {
  it('is what the measured input holds beyond the parts, never below zero', () => {
    const use = (measured: number | null, estimated: number) =>
      ({
        estimated,
        measured: measured === null ? null : { tokens: measured, at: 0 },
      }) as Parameters<typeof extrasOf>[0]
    expect(extrasOf(use(100, 80))).toBe(20)
    expect(extrasOf(use(60, 80))).toBe(0)
    expect(extrasOf(use(null, 80))).toBe(0)
  })
})
