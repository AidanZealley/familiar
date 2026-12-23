import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openVoiceRooms, type VoiceRooms } from './voice-rooms.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A connection for `names`, and the requests it's sent. */
const connect = (rooms: VoiceRooms, ...names: string[]) => {
  const asked: { id: string; room: string }[] = []
  const close = vi.fn()
  const { hear, leave } = rooms.connect({
    send: ({ id, room }) => void asked.push({ id, room }),
    close,
  })
  hear({ type: 'rooms', rooms: names })
  return { asked, close, hear, leave }
}

test('knows a room only while its connection lasts', () => {
  const rooms = openVoiceRooms()
  const changed = vi.fn()
  rooms.watch(changed)
  const one = connect(rooms, 'Kitchen', 'Office')
  const other = connect(rooms, 'kitchen')
  expect(rooms.list()).toEqual(['Kitchen', 'Office'])
  expect(rooms.has(' KITCHEN')).toBe(true)

  one.leave()
  expect(rooms.list()).toEqual(['kitchen'])
  other.leave()
  expect(rooms.has('Kitchen')).toBe(false)
  expect(changed).toHaveBeenCalledTimes(4)
})

test('asks the newest connection, once at a time in each room', async () => {
  const rooms = openVoiceRooms()
  const old = connect(rooms, 'Kitchen')
  const { asked, hear } = connect(rooms, 'Kitchen', 'Office')
  const kitchen = rooms.listen('kitchen')
  expect(await rooms.listen('Kitchen')).toBe('starting')
  const office = rooms.listen('Office')
  expect(old.asked).toEqual([])
  expect(asked.map(({ room }) => room)).toEqual(['Kitchen', 'Office'])

  // Only the one asked can answer.
  old.hear({ type: 'listening', id: asked[0]!.id })
  hear({ type: 'failed', id: asked[0]!.id, reason: 'busy' })
  hear({ type: 'listening', id: asked[1]!.id })
  expect(await kitchen).toBe('busy')
  expect(await office).toBe('listening')

  void rooms.listen('Kitchen')
  expect(asked).toHaveLength(3)
})

test('fails when the connection goes, or never answers and is dropped', async () => {
  const rooms = openVoiceRooms()
  expect(await rooms.listen('Kitchen')).toBe('unavailable')

  const gone = connect(rooms, 'Kitchen')
  const cut = rooms.listen('Kitchen')
  gone.leave()
  expect(await cut).toBe('unavailable')

  const silent = connect(rooms, 'Kitchen')
  const unanswered = rooms.listen('Kitchen')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await unanswered).toBe('no-response')
  expect(silent.close).toHaveBeenCalledOnce()
  expect(rooms.list()).toEqual([])
})
