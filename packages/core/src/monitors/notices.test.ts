import type {
  ClassifierApi,
  ClassifierModel,
  ClassifierResult,
  Models,
} from '@earendil-works/pi-ai'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test } from 'vitest'
import type { Notification, NotificationContext } from '../notify.ts'
import type { RoomApi } from '../rooms/index.ts'
import type { NoticeData, ToolRunData } from '../rooms/log.ts'
import { fakeClock, fauxModels, testHost } from '../testing.ts'
import { FOLLOW_UP_AFTER_MS, type NewMonitor } from './index.ts'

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
  const source = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [familiar.id],
  })
  const { monitor } = await familiar.monitors.create({
    ...tankFull(source.id, host.dm().id),
    proactivity: 'follow-up',
  })
  const later = (ms: number) => clock.advanceTo(clock.now() + ms)
  const about = () => told.map((context) => 'about' in context && context.about)

  await workspace.monitors.push(source.token, { tank: 'full' })
  await expect.poll(about).toEqual(['fired'])
  later(FOLLOW_UP_AFTER_MS)
  await expect.poll(about).toEqual(['fired', 'repeat'])
  later(FOLLOW_UP_AFTER_MS)

  // Resolved before its follow-up: no repeat.
  await workspace.monitors.push(source.token, { tank: 'ok' })
  await workspace.monitors.push(source.token, { tank: 'full' })
  await expect.poll(about).toEqual(['fired', 'repeat', 'fired'])
  await workspace.monitors.push(source.token, { tank: 'ok' })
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
  await workspace.monitors.push(source.token, { tank: 'full' })
  await expect
    .poll(async () => (await entriesOf(host.dm(), 'familiar.notice')).length)
    .toBe(3)
  expect(told).toHaveLength(3)
})

/** `models` with a decision model that always chooses to judge. */
function judging(models: Models): Models {
  const triage = {
    id: 'triage',
    name: 'Triage',
    provider: 'faux',
    type: 'classifier',
  } as unknown as ClassifierModel<ClassifierApi>
  const overrides: Partial<Models> = {
    getAvailableOfType: (async (type: string) =>
      type === 'classifier' ? [triage] : []) as Models['getAvailableOfType'],
    classify: async () =>
      ({
        provider: 'faux',
        model: 'triage',
        answers: {
          notice: {
            type: 'choice',
            choice: 'judge',
            probabilities: { judge: 0.9, send: 0.1 },
            confidence: 0.9,
          },
        },
        usage: {
          input: 50,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 51,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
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

test('a monitor with context is triaged and judged, charged as proactive, and goes as written past the cap', async () => {
  const { faux, models } = fauxModels()
  const host = await testHost({ models: judging(models), maxProactiveCalls: 3 })
  const workspace = host.workspace()
  const source = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [host.familiar().id],
  })
  const withPresence = {
    ...tankFull(source.id, host.dm().id),
    signals: {
      tank: { source: source.id, path: 'tank' },
      presence: { source: source.id, path: 'presence' },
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
    await workspace.monitors.push(source.token, { tank: 'ok', presence })
    await workspace.monitors.push(source.token, { tank: 'full', presence })
  }

  // Triage chooses to judge; the judgement turn's words go out.
  faux.setResponses([fauxAssistantMessage('The tank is full and you are out.')])
  await fire('away')
  await expect.poll(texts).toEqual(['The tank is full and you are out.'])

  // The third call is triage; the judgement would pass the cap: as written.
  await fire('home')
  await expect.poll(async () => (await texts()).length).toBe(2)
  expect((await texts())[1]).toBe('The dehumidifier tank is full.')
  const kinds = (await workspace.usage.requests()).requests
    .map(({ kind }) => kind)
    .filter((kind) => kind === 'proactive')
  expect(kinds).toHaveLength(3)
})
