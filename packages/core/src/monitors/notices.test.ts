import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test } from 'vitest'
import type { Notification } from '../notify.ts'
import type { RoomApi } from '../rooms/index.ts'
import type { NoticeData, ToolRunData } from '../rooms/log.ts'
import { testHost } from '../testing.ts'
import type { NewMonitor } from './index.ts'

const tankFull = (source: string, room: number): NewMonitor => ({
  room: room as never,
  people: ['aidan'],
  creator: { id: 'aidan', name: 'Aidan' },
  signals: { tank: { source, path: 'tank' } },
  when: { signal: 'tank', is: 'full' },
  notice: { title: 'Tank full', text: 'The dehumidifier tank is full.' },
  proactivity: 'notify',
})

const entriesOf = async (room: RoomApi, kind: string) =>
  (await room.history({ order: 'ascending' }, 100)).items.filter(
    (entry) => entry.kind === kind,
  )

test('each occurrence is delivered once, and a restart delivers none again', async () => {
  const sent: Notification[] = []
  const notify = async (notification: Notification) => {
    sent.push(notification)
  }
  const host = await testHost({ notify })
  const source = await host.workspace().monitors.sources.add({
    name: 'Home',
    familiars: [host.familiar().id],
  })
  await host.familiar().monitors.create(tankFull(source.id, host.dm().id))
  const notices = () => entriesOf(host.dm(), 'familiar.notice')
  await host.workspace().monitors.push(source.token, { tank: 'full' })
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({
    title: 'Familiar',
    body: 'Tank full: The dehumidifier tank is full.',
  })

  // Still firing after a restart, from its stored state: nothing new goes.
  await host.reopen()
  await host.workspace().monitors.push(source.token, { tank: 'full', fan: 1 })
  const [only, ...rest] = await notices()
  expect(rest).toEqual([])
  expect(only!.data).toMatchObject({
    title: 'Tank full',
    values: { tank: 'full' },
    actions: [],
  })
  expect(sent).toHaveLength(1)

  // The next occurrence is a notice of its own.
  await host.workspace().monitors.push(source.token, { tank: 'ok' })
  await host.workspace().monitors.push(source.token, { tank: 'full' })
  await expect.poll(() => sent.length).toBe(2)
  expect(await notices()).toHaveLength(2)
})

test("a notice's action runs once per tap and its run names the notice", async () => {
  const calls: string[] = []
  const server = new Server(
    { name: 'printer', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'cancel_print',
        inputSchema: { type: 'object' as const },
        annotations: { destructiveHint: true },
      },
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    calls.push(params.name)
    return { content: [{ type: 'text', text: 'cancelled' }] }
  })
  const host = await testHost({
    mcpStdio: () => {
      const [client, end] = InMemoryTransport.createLinkedPair()
      void server.connect(end)
      return client
    },
  })
  const workspace = host.workspace()
  await workspace.mcp.add({
    name: 'printer',
    transport: { type: 'stdio', command: 'printer', args: [] },
  })
  await expect
    .poll(async () => {
      const [connection] = await workspace.connections.list()
      return connection?.kind === 'mcp' && connection.status.type
    })
    .toBe('connected')
  const familiar = host.familiar()
  await familiar.setCapabilities({ mcp: ['printer'] })
  const source = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [familiar.id],
  })
  const cancel = { tool: 'mcp__printer__cancel_print', args: {} }
  await familiar.monitors.create({
    ...tankFull(source.id, host.dm().id),
    actions: [{ label: 'Cancel', done: 'Cancelled', ...cancel }],
  })
  await workspace.monitors.push(source.token, { tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice')).length)
    .toBe(1)
  const [notice] = await entriesOf(host.dm(), 'familiar.notice')
  expect((notice!.data as NoticeData).actions).toEqual([
    { label: 'Cancel', done: 'Cancelled', ...cancel, destructive: true },
  ])

  const tap = (action: number, requestId: string) =>
    workspace.tools.run({
      familiar: familiar.id,
      room: host.dm().id,
      author: { id: 'aidan', name: 'Aidan' },
      ...cancel,
      approved: true,
      requestId,
      from: { notice: notice!.id, action },
    })
  // Not an action this notice has: nothing runs.
  expect(await tap(1, 'wrong')).toEqual({ outcome: 'unavailable' })
  expect(await tap(0, 'tap')).toEqual({ outcome: 'done' })
  expect(await tap(0, 'tap')).toEqual({ outcome: 'done' })
  expect(calls).toEqual(['cancel_print'])
  const runs = await entriesOf(host.dm(), 'familiar.tool-run')
  expect(runs.map(({ data }) => (data as ToolRunData).from)).toEqual([
    { notice: notice!.id, action: 0 },
  ])

  // Settled when written: with its server gone, the next notice's button
  // still takes a second tap.
  await workspace.mcp.remove('printer')
  await workspace.monitors.push(source.token, { tank: 'ok' })
  await workspace.monitors.push(source.token, { tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice')).length)
    .toBe(2)
  const [, later] = await entriesOf(host.dm(), 'familiar.notice')
  expect((later!.data as NoticeData).actions[0]?.destructive).toBe(true)
})
