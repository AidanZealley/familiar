import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test } from 'vitest'
import type { Notification, NotificationContext } from '../notify.ts'
import type { RoomApi } from '../rooms/index.ts'
import type { NoticeData, ToolRunData } from '../rooms/log.ts'
import { fakeClock, fauxModels, homeWebhook, testHost } from '../testing.ts'
import { FOLLOW_UP_AFTER_MS, type NewMonitor } from './index.ts'

const tankFull = (webhook: string, room: number): NewMonitor => ({
  room: room as never,
  people: ['aidan'],
  creator: { id: 'aidan', name: 'Aidan' },
  signals: { tank: { webhook, path: 'tank' } },
  trigger: { kind: 'state', when: { signal: 'tank', is: 'full' } },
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
  const webhook = await homeWebhook(host, host.familiar().id)
  await host.familiar().monitors.create(tankFull(webhook.id, host.dm().id))
  const notices = () => entriesOf(host.dm(), 'familiar.notice')
  await webhook.send({ tank: 'full' })
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({
    title: 'Familiar',
    body: 'Tank full: The dehumidifier tank is full.',
  })

  // Still firing after a restart, from its stored state: nothing new goes.
  await host.reopen()
  await webhook.send({ tank: 'full', fan: 1 })
  const [only, ...rest] = await notices()
  expect(rest).toEqual([])
  expect(only!.data).toMatchObject({
    title: 'Tank full',
    values: { tank: 'full' },
    actions: [],
  })
  expect(sent).toHaveLength(1)

  // The next occurrence is a notice of its own.
  await webhook.send({ tank: 'ok' })
  await webhook.send({ tank: 'full' })
  await expect.poll(() => sent.length).toBe(2)
  expect(await notices()).toHaveLength(2)
})

async function printer() {
  const calls: string[] = []
  const server = new Server(
    { name: 'printer', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'snapshot',
        inputSchema: { type: 'object' as const },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'cancel_print',
        inputSchema: { type: 'object' as const },
        annotations: { destructiveHint: true },
      },
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    calls.push(params.name)
    if (params.name === 'snapshot') {
      return {
        content: [
          {
            type: 'image',
            mimeType: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
          },
        ],
      }
    }
    return { content: [{ type: 'text', text: 'cancelled' }] }
  })
  const host = await testHost({
    images: {
      processor: {
        prepare: async (bytes, mimeType) => ({
          data: btoa(String.fromCharCode(...bytes)),
          mimeType,
        }),
      },
    },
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
  const webhook = await homeWebhook(host, familiar.id)
  const cancel = { tool: 'mcp__printer__cancel_print', args: {} }
  return { calls, host, workspace, familiar, webhook, cancel }
}

test('a notice takes its picture only when it fires, and only with a read-only tool', async () => {
  const { calls, host, familiar, webhook, cancel } = await printer()
  const monitor = tankFull(webhook.id, host.dm().id)
  await expect(
    familiar.monitors.create({ ...monitor, picture: cancel }),
  ).rejects.toThrow('picture.tool')
  await familiar.monitors.create({
    ...monitor,
    picture: { tool: 'mcp__printer__snapshot', args: {} },
  })
  expect(calls).toEqual([])
  await webhook.send({ tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice'))[0]?.data)
    .toMatchObject({ picture: { mimeType: 'image/png' } })
  expect(calls).toEqual(['snapshot'])
})

test("a notice's action runs once per tap and its run names the notice", async () => {
  const { calls, host, workspace, familiar, webhook, cancel } = await printer()
  await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    actions: [{ label: 'Cancel', done: 'Cancelled', ...cancel }],
  })
  await webhook.send({ tank: 'full' })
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
  await webhook.send({ tank: 'ok' })
  await webhook.send({ tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice')).length)
    .toBe(2)
  const [, later] = await entriesOf(host.dm(), 'familiar.notice')
  expect((later!.data as NoticeData).actions[0]?.destructive).toBe(true)
})

test('follow-up tells once more while still unresolved, and See less steps down to asking, with undo', async () => {
  const clock = fakeClock(Date.UTC(2026, 11, 16, 9))
  const told: NotificationContext[] = []
  const host = await testHost({
    now: clock.now,
    setTimer: clock.setTimer,
    notify: async (_notification, context) => {
      told.push(context!)
    },
  })
  const workspace = host.workspace()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  const { monitor } = await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    proactivity: 'follow-up',
  })
  const later = (ms: number) => clock.advanceTo(clock.now() + ms)
  const about = () => told.map((context) => 'about' in context && context.about)

  await webhook.send({ tank: 'full' })
  await expect.poll(about).toEqual(['fired'])
  later(FOLLOW_UP_AFTER_MS)
  await expect.poll(about).toEqual(['fired', 'repeat'])
  later(FOLLOW_UP_AFTER_MS)

  // Resolved before its follow-up: no repeat.
  await webhook.send({ tank: 'ok' })
  await webhook.send({ tank: 'full' })
  await expect.poll(about).toEqual(['fired', 'repeat', 'fired'])
  await webhook.send({ tank: 'ok' })
  later(FOLLOW_UP_AFTER_MS)
  await workspace.monitors.settled()
  expect(about()).toEqual(['fired', 'repeat', 'fired'])

  // One step at a time, undone by setting it back; quiet only asks.
  const { seeLess } = familiar.monitors
  expect(await seeLess(monitor.id)).toEqual({
    outcome: 'quieter',
    was: 'follow-up',
    now: 'notify',
  })
  await familiar.monitors.setProactivity(monitor.id, 'follow-up')
  await seeLess(monitor.id)
  await seeLess(monitor.id)
  expect(await seeLess(monitor.id)).toEqual({ outcome: 'ask' })
  expect((await familiar.monitors.list())[0]?.proactivity).toBe('quiet')

  // Quiet posts the notice and tells no one.
  await webhook.send({ tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice')).length)
    .toBe(3)
  expect(told).toHaveLength(3)
})

test('a monitor with context uses one judgement call, charged as proactive, and goes as written past the cap', async () => {
  const { faux, models } = fauxModels()
  const host = await testHost({ models, maxProactiveCalls: 1 })
  const workspace = host.workspace()
  const webhook = await homeWebhook(host, host.familiar().id)
  const withPresence = {
    ...tankFull(webhook.id, host.dm().id),
    signals: {
      tank: { webhook: webhook.id, path: 'tank' },
      presence: { webhook: webhook.id, path: 'presence' },
    },
  }
  // Context only judges the notice: it can't fire it too.
  await expect(
    host.familiar().monitors.create({ ...withPresence, context: ['tank'] }),
  ).rejects.toThrow(/can't be context too/)
  await host
    .familiar()
    .monitors.create({ ...withPresence, context: ['presence'] })
  const texts = async () =>
    (await entriesOf(host.dm(), 'familiar.notice')).map(
      ({ data }) => (data as NoticeData).text,
    )
  const fire = async (presence: string) => {
    await webhook.send({ tank: 'ok', presence })
    await webhook.send({ tank: 'full', presence })
  }

  // The judgement model can rewrite the notice without a classifier.
  faux.setResponses([fauxAssistantMessage('The tank is full and you are out.')])
  await fire('away')
  await expect.poll(texts).toEqual(['The tank is full and you are out.'])

  // The next notice uses its original wording at the cap.
  faux.setResponses([fauxAssistantMessage('This rewrite exceeds the cap.')])
  await fire('home')
  await expect.poll(async () => (await texts()).length).toBe(2)
  expect((await texts())[1]).toBe('The dehumidifier tank is full.')
  const kinds = (await workspace.usage.requests()).requests
    .map(({ kind }) => kind)
    .filter((kind) => kind === 'proactive')
  expect(kinds).toHaveLength(1)
})
