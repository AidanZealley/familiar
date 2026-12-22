import { expect, onTestFinished, test } from 'vitest'
import type { LiveUpdate } from '@familiar-ai/core/http'
import { createLive } from './live.ts'
import { frame, testServer, tick } from './testing.ts'

const source = (tool: string) => ({ familiar: 1, source: { tool, args: {} } })
const value = (value: unknown) => ({ value, at: 1 }) as LiveUpdate

test('everything watched shares one stream, which reopens only when what is watched changes', async () => {
  const server = testServer()
  const live = createLive(
    'http://familiar.test/rooms/9/live/events',
    server.fetch,
  )
  onTestFinished(live.disconnect)
  const watch = (tool: string) => {
    const heard: LiveUpdate[] = []
    const stop = live.watch(source(tool), (update) => heard.push(update))
    return { heard, stop }
  }
  const asked = async () =>
    (
      (await server.requests.at(-1)!.clone().json()) as {
        sources: { source: { tool: string } }[]
      }
    ).sources.map(({ source }) => source.tool)
  const send = (source: number, update: LiveUpdate) =>
    server.send(frame('live', { source, update }))

  const milk = watch('list')
  const print = watch('print')
  await tick()
  expect(server.connections()).toBe(1)
  expect(await asked()).toEqual(['list', 'print'])
  send(0, value(['Milk']))
  send(1, value('printing'))
  await tick()
  expect(milk.heard).toEqual([value(['Milk'])])
  expect(print.heard).toEqual([value('printing')])

  // Another of the same, and a card drawn again, use what's there.
  const same = watch('list')
  print.stop()
  const redrawn = watch('print')
  await tick()
  expect(server.connections()).toBe(1)
  expect(same.heard).toEqual([value(['Milk'])])
  expect(redrawn.heard).toEqual([value('printing')])
  send(1, value('done'))
  await tick()
  expect(redrawn.heard.at(-1)).toEqual(value('done'))
  expect(print.heard).toHaveLength(1)

  milk.stop()
  same.stop()
  await tick()
  expect(server.connections()).toBe(2)
  expect(await asked()).toEqual(['print'])
  send(0, value('idle'))
  await tick()
  expect(redrawn.heard.at(-1)).toEqual(value('idle'))

  // Lost, each says so; what it last knew is the listener's to keep.
  server.drop()
  await tick()
  expect(redrawn.heard.at(-1)).toEqual({ problem: 'The connection was lost.' })

  redrawn.stop()
  await tick()
  expect(server.connections()).toBe(2)
})

test('a refused stream is a problem for everything on it', async () => {
  const server = testServer()
  server.refuse(403)
  const live = createLive(
    'http://familiar.test/rooms/9/live/events',
    server.fetch,
  )
  onTestFinished(live.disconnect)
  const heard: LiveUpdate[] = []
  live.watch(source('list'), (update) => heard.push(update))
  await tick()
  expect(heard).toEqual([{ problem: "You can't watch this." }])
})
