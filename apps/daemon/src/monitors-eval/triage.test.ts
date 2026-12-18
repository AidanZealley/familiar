import type { ClassifierResult } from '@earendil-works/pi-ai'
import { expect, test } from 'vitest'
import { FIRINGS, runTriage } from './triage.ts'

const answer = (choice: string | undefined): ClassifierResult =>
  ({
    api: 'stub',
    provider: 'stub',
    model: 'stub',
    answers:
      choice === undefined
        ? {}
        : {
            notice: {
              type: 'choice',
              choice,
              probabilities: {},
              confidence: 1,
            },
          },
    usage: { totalTokens: 100, cost: { total: 0.001 } },
    stopReason: choice === undefined ? 'error' : 'stop',
    timestamp: 0,
  }) as unknown as ClassifierResult

test('triage is scored apart for wrongly judging and wrongly sending, a failed call counting as sent', async () => {
  // Judges everything but the first firing, whose call fails.
  let calls = 0
  const score = await runTriage(
    FIRINGS,
    async () => ({
      result: answer(calls++ === 0 ? undefined : 'judge'),
      ms: 10,
    }),
    'stub',
  )
  expect(FIRINGS[0]!.expected).toBe('send')
  expect(score).toMatchObject({
    correct: 9,
    wronglyJudged: 7,
    wronglySent: 0,
    failed: 1,
    tokens: { total: 1600, perFiring: 100 },
    ms: { median: 10, p95: 10 },
  })
})
