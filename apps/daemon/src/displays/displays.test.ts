import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DisplayState } from '@familiar-ai/web/display'
import { expect, test } from 'vitest'
import { NameTaken, openDisplays } from './displays.ts'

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
      display: { id: 'a', ...kitchen, view: { kind: 'home' } },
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
    { id: 'a', name: 'Counter', location: 'Kitchen', view, online: false },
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
    { id: 'a', view: { ...view, computer: null } },
    { id: 'b', view: { kind: 'home' } },
  ])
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
