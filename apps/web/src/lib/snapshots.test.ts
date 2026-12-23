import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { startRestore } from './snapshots'

const answers: (() => Response)[] = []
const says = (restore: object | null) => () => Response.json({ restore })
const accepts = (last: string) => () => Response.json({ last }, { status: 202 })
const effect = { fromAnother: false, removed: [] }
const down = () => {
  throw new TypeError('Failed to fetch')
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () =>
    (answers.length > 1 ? answers.shift()! : answers[0]!)(),
  )
})
afterEach(() => {
  answers.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const outcome = async (promise: Promise<unknown>, ms: number) => {
  const settled = promise.catch((error: Error) => error.message)
  await vi.advanceTimersByTimeAsync(ms)
  return settled
}

test('follows a restore however long Familiar is stopped, to its record', async () => {
  const last = { startedAt: 'before', phase: 'done' }
  const done = { startedAt: 'now', phase: 'done' }
  answers.push(
    accepts('before'),
    says(last),
    ...Array(90).fill(down),
    says(done),
  )
  expect(await outcome(startRestore('a', effect, 'before'), 100_000)).toEqual({
    restore: done,
  })
})

test('gives up when Familiar keeps answering and none starts', async () => {
  // Another device's, since this page last looked.
  const other = { startedAt: 'other', phase: 'done' }
  answers.push(accepts('other'), says(other))
  expect(await outcome(startRestore('a', effect, 'before'), 70_000)).toContain(
    "didn't start",
  )
})

test('says why Familiar refused', async () => {
  answers.push(() => Response.json({ error: 'Busy.' }, { status: 409 }))
  expect(await outcome(startRestore('a', effect), 0)).toBe('Busy.')
})
