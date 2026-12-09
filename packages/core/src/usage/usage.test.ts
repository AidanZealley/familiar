import type {
  ClassifierApi,
  ClassifierModel,
  ClassifierResult,
  Models,
} from '@earendil-works/pi-ai'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import type { EntryId } from '@earendil-works/pi-durable'
import { expect, test } from 'vitest'
import { fauxModels, replyTo, testHost, TEST_ZONE, timeAt } from '../testing.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { UsageRequest } from './ledger.ts'
import { spansOf, summarize } from './summary.ts'

const USAGE = {
  input: 100,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 105,
  cost: {
    input: 0.001,
    output: 0.0005,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0.0015,
  },
}

/** Faux models, plus a decision model that answers yes and costs `USAGE`. */
function withJudge(models: Models): Models {
  const judge = {
    id: 'judge',
    name: 'Judge',
    provider: 'faux',
    type: 'classifier',
  } as unknown as ClassifierModel<ClassifierApi>
  const overrides: Partial<Models> = {
    getAvailableOfType: (async (type: string) =>
      type === 'classifier' ? [judge] : []) as Models['getAvailableOfType'],
    classify: async (_model, { questions }) =>
      ({
        provider: 'faux',
        model: 'judge',
        answers: Object.fromEntries(
          Object.keys(questions).map((id) => [
            id,
            { type: 'bool', value: true, probability: 0.9 },
          ]),
        ),
        usage: USAGE,
        stopReason: 'stop',
        timestamp: Date.now(),
      }) as unknown as ClassifierResult,
  }
  return new Proxy(models, {
    get: (target, key) => {
      const value =
        overrides[key as keyof Models] ?? Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

test("usage reads each Familiar's calls once, linked to their room, with decisions charged to the Familiar they're for", async () => {
  const { faux, models } = fauxModels()
  const host = await testHost({ models: withJudge(models) })
  const workspace = host.workspace()
  const familiar = host.familiar()
  const dm = host.dm()
  faux.setResponses([fauxAssistantMessage('Hello.')])
  const first = await dm.post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Hi',
    requestId: 'hi',
  })
  await replyTo(dm, first)

  const [chat] = (await workspace.usage.requests()).requests
  expect(chat).toMatchObject({
    familiar: familiar.id,
    kind: 'chat',
    provider: 'faux',
    room: dm.id,
    cause: first,
  })

  // Recorded in the upkeep conversation, read from there.
  const question = {
    state: { message: 'Hi' },
    questions: {
      yes: {
        type: 'bool',
        instructions: 'Yes?',
        criteria: { true: 'yes', false: 'no' },
      },
    },
  } as const
  expect(await workspace.decide(question, 1000, familiar.id)).toBeDefined()
  faux.setResponses([fauxAssistantMessage('Hello again.')])
  await host.say('Again')

  // Each read folds on only what's new: nothing counted twice.
  const all = (await workspace.usage.requests()).requests
  expect(all.map(({ kind }) => kind)).toEqual(['chat', 'decision', 'chat'])
  expect(all[1]).toMatchObject({
    familiar: familiar.id,
    model: 'judge',
    input: 100,
    cost: 0.0015,
  })
  const page = await workspace.usage.requests({ limit: 2 })
  expect(page.requests).toEqual(all.slice(0, 2))
  expect(
    await workspace.usage.requests({ before: page.next as EntryId }),
  ).toEqual({ requests: all.slice(2) })

  // Nothing compacted, so the window holds every call ever made.
  const summary = await workspace.usage.summary(7)
  expect(summary.totals.requests).toBe(3)
  expect(summary.lifetime.spend.input).toBe(summary.totals.input)
  expect(summary.lifetime.compaction.input).toBe(0)
  expect(summary.lifetime.since).toBe(all[2]!.at)
})

const request = (
  at: string,
  familiar: number,
  overrides: Partial<UsageRequest> = {},
): UsageRequest => ({
  entry: 1 as EntryId,
  at: timeAt(at),
  familiar: familiar as FamiliarId,
  kind: 'chat',
  provider: 'p',
  model: 'm',
  input: 10,
  cacheRead: 30,
  cacheWrite: 0,
  output: 1,
  cost: 1,
  ...overrides,
})

test("a window's days start at midnight in the workspace's zone, and one day is the last 24 hours", () => {
  const now = timeAt('2026-03-10 09:30')
  const requests = [
    request('2026-03-10 00:00', 1),
    request('2026-03-09 23:59', 2),
    request('2026-03-09 12:00', 1, { kind: 'memory' }),
    request('2026-03-09 12:10', 1, { kind: 'memory' }),
    // Before the 2-day window.
    request('2026-03-08 23:59', 1),
  ]

  const days = summarize(requests, spansOf(2, now, TEST_ZONE))
  expect(days.bins.map(({ start }) => start)).toEqual([
    timeAt('2026-03-09 00:00'),
    timeAt('2026-03-10 00:00'),
  ])
  expect(days.bins[1]!.spend).toEqual([
    expect.objectContaining({ familiar: 1, kind: 'chat', requests: 1 }),
  ])
  // Split by Familiar and kind.
  expect(days.bins[0]!.spend).toEqual([
    expect.objectContaining({ familiar: 2, kind: 'chat', requests: 1 }),
    expect.objectContaining({
      familiar: 1,
      kind: 'memory',
      requests: 2,
      cost: 2,
    }),
  ])
  expect(days.totals).toMatchObject({ requests: 4, cacheHitRate: 0.75 })

  const hours = summarize(requests, spansOf(1, now, TEST_ZONE))
  expect(hours.bins).toHaveLength(24)
  expect(hours.bins[0]!.start).toBe(timeAt('2026-03-09 10:00'))
  expect(hours.bins.at(-1)!.start).toBe(timeAt('2026-03-10 09:00'))
  expect(hours.totals.requests).toBe(4)
})
