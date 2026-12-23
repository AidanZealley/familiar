import { expect, test, vi } from 'vitest'
import { changeover } from './changeover.ts'

const fail = (message: string) => () => {
  throw new Error(message)
}
/** What happened, in order. */
const run = async (
  change: Partial<Parameters<typeof changeover>[0]>,
  service: Partial<Parameters<typeof changeover>[0]['service']> = {},
) => {
  const events: string[] = []
  const does = (event: string, then?: () => unknown) =>
    vi.fn((): never => {
      events.push(event)
      return then?.() as never
    })
  const outcome = await changeover({
    service: {
      stop: does('stop', service.stop),
      start: does('start', service.start),
      install: does('install', service.install),
    },
    change: does('change', change.change),
    answers: does('answers', change.answers),
    undo: change.undo ?? (() => does('undo')),
    ...(change.answersAfterUndo && {
      answersAfterUndo: does('answers', change.answersAfterUndo),
    }),
  }).catch((error: Error) => error.message)
  return { events, outcome }
}

test('starts again however it fails, going back once the change was made', async () => {
  expect(await run({ change: fail('full') })).toEqual({
    events: ['stop', 'change', 'start'],
    outcome: 'full',
  })
  expect(
    await run({ answers: fail('quiet'), answersAfterUndo: async () => {} }),
  ).toEqual({
    events: [
      'stop',
      'change',
      'start',
      'answers',
      'stop',
      'undo',
      'start',
      'answers',
    ],
    outcome: { failure: new Error('quiet'), recovered: true },
  })
  // Stopping can fail having already kept it from starting.
  expect(await run({}, { stop: fail('denied') })).toEqual({
    events: ['stop', 'start'],
    outcome: 'denied',
  })
  // Going back fails too, but Familiar is still started with what's there.
  const lost = await run({ answers: fail('quiet'), undo: () => fail('lost') })
  expect(lost.outcome).toBe('lost')
  expect(lost.events.at(-1)).toBe('start')
})

test("a service that won't start is registered again to go back", async () => {
  const { events, outcome } = await run({}, { start: fail('no unit') })
  expect(events).toEqual([
    'stop',
    'change',
    'start',
    'stop',
    'undo',
    'start',
    'install',
    'answers',
  ])
  expect(outcome).toMatchObject({ recovered: true })
})

test('with nothing to go back to, says why it failed', async () => {
  expect(await run({ answers: fail('quiet'), undo: () => undefined })).toEqual({
    events: ['stop', 'change', 'start', 'answers'],
    outcome: 'quiet',
  })
})
