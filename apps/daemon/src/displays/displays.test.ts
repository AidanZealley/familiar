import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DisplayState } from '@familiar-ai/web/display'
import { expect, onTestFinished, test, vi } from 'vitest'
import { NameTaken, openDisplays, QUIET_MS } from './displays.ts'

const kitchen = { name: 'Kitchen Show', location: 'Kitchen' }

test('a new screen shows a number until it is added, and again once removed', () => {
  const displays = openDisplays()
  const told: DisplayState[] = []
  displays.watch('a', (state) => told.push(state))
  const { waiting } = displays.list()
  expect(waiting).toEqual([{ id: 'a', code: expect.stringMatching(/^\d{4}$/) }])
  const number = { kind: 'new', code: waiting[0]!.code }

  displays.save('a', kitchen)
  expect(displays.list().waiting).toEqual([])
  displays.remove('a')
  expect(told).toEqual([
    number,
    {
      kind: 'added',
      display: { id: 'a', ...kitchen, view: { kind: 'home' }, shown: 0 },
    },
    number,
  ])
})

test('a screen nobody added is forgotten when its last page closes', () => {
  const displays = openDisplays()
  const first = displays.watch('a', () => {})
  const second = displays.watch('a', () => {})
  first()
  expect(displays.list().waiting).toHaveLength(1)
  second()
  expect(displays.list().waiting).toEqual([])
})

test('a display keeps its view through a rename, a closed screen and a restart', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'displays-')), 'displays.json')
  const view = {
    kind: 'familiar',
    familiar: 3,
    computer: 'browser',
  } as const
  const before = openDisplays(path)
  before.save('a', kitchen)
  expect(before.show('a', view)).toBe(true)
  before.save('a', { ...kitchen, name: 'Counter' })

  const after = openDisplays(path)
  expect(after.list().displays).toEqual([
    {
      id: 'a',
      name: 'Counter',
      location: 'Kitchen',
      view,
      shown: 1,
      online: false,
    },
  ])
  after.watch('a', () => {})
  expect(after.list().displays[0]!.online).toBe(true)
})

test('a display saved before one could show a computer still loads', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'displays-')), 'displays.json')
  const view = { kind: 'familiar', familiar: 3 }
  writeFileSync(
    path,
    JSON.stringify({
      a: { ...kitchen, view },
      b: { name: 'TV', location: 'Lounge', view: { kind: 'home' } },
    }),
  )
  expect(openDisplays(path).list().displays).toMatchObject([
    { id: 'a', view: { ...view, computer: null }, shown: 0 },
    { id: 'b', view: { kind: 'home' } },
  ])
})

test('counts what a display is told to show, not a rename', () => {
  const displays = openDisplays()
  const shown = () => displays.list().displays[0]!.shown
  displays.save('a', kitchen)
  const view = { kind: 'familiar', familiar: 3, computer: 'browser' } as const
  displays.show('a', view)
  displays.show('a', view)
  expect(shown()).toBe(2)
  displays.save('a', { ...kitchen, name: 'Counter' })
  displays.watch('a', () => {})
  displays.turn('Kitchen', 3)
  expect(shown()).toBe(2)
  displays.turn('Kitchen', 4)
  expect(shown()).toBe(3)
})

test('screens never run out of numbers', () => {
  const displays = openDisplays()
  for (let id = 0; id <= 1000; id++) {
    displays.watch(String(id), () => {})
  }
  const codes = displays.list().waiting.map(({ code }) => code)
  expect(new Set(codes).size).toBe(1001)
  expect(codes.at(-1)).toMatch(/^\d{5}$/)
})

test('two displays never share a name, and only an added one can be pointed', () => {
  const displays = openDisplays()
  displays.save('a', kitchen)
  expect(() =>
    displays.save('b', { ...kitchen, name: ' kitchenshow' }),
  ).toThrow(NameTaken)
  displays.save('a', kitchen)
  expect(displays.show('b', { kind: 'home' })).toBe(false)
})

test('speaking to a Familiar shows it until it has been quiet a while', () => {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const path = join(mkdtempSync(join(tmpdir(), 'displays-')), 'displays.json')
  const displays = openDisplays(path)
  displays.save('a', kitchen)
  displays.save('b', { name: 'TV', location: 'Lounge' })
  const view = (from = displays) => from.list().displays[0]!.view
  const told: DisplayState[] = []
  displays.watch('a', (state) => told.push(state))

  displays.turn(' KITCHEN', 3)
  expect(view()).toMatchObject({ familiar: 3, computer: null })
  expect(displays.list().displays[1]!.view).toEqual({ kind: 'home' })

  // Still talking, then spoken to again: the quiet starts over each time.
  for (const go of [displays.keep, displays.turn]) {
    vi.advanceTimersByTime(QUIET_MS - 1)
    go('Kitchen', 3)
  }
  vi.advanceTimersByTime(QUIET_MS - 1)
  expect(view()).toMatchObject({ familiar: 3 })
  // Only told when what it shows changes: Home, 3, then Home.
  expect(told).toHaveLength(2)
  vi.advanceTimersByTime(1)
  expect(view()).toEqual({ kind: 'home' })
  expect(told).toHaveLength(3)

  // One put there to stay does, however often it's spoken to.
  const chosen = { kind: 'familiar', familiar: 3, computer: 'browser' } as const
  displays.turn('Kitchen', 3)
  displays.show('a', chosen)
  displays.turn('Kitchen', 3)
  displays.keep('Kitchen', 3)
  vi.advanceTimersByTime(QUIET_MS * 2)
  expect(view()).toEqual(chosen)

  // Its time counts while nothing runs: here, one read back part way through,
  // and one after it.
  displays.turn('Kitchen', 4)
  vi.advanceTimersByTime(QUIET_MS / 2)
  const saved = readFileSync(path, 'utf8')
  const back = openDisplays(path)
  expect(view(back)).toMatchObject({ familiar: 4 })
  vi.advanceTimersByTime(QUIET_MS / 2)
  expect(view(back)).toEqual({ kind: 'home' })
  writeFileSync(path, saved)
  expect(view(openDisplays(path))).toEqual({ kind: 'home' })
})
