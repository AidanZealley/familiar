import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import {
  InMemoryTransport,
  McpServer,
  Server,
  type Transport,
} from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { expect, test } from 'vitest'
import { createWebhookApi } from '../http/index.ts'
import { fauxAssistantMessage, fauxToolCall } from '../models/faux.ts'
import { keepNothing, scriptedModels } from '../models/scripted.ts'
import { fakeClock, testHost } from '../testing.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { harnessOptions } from '../workspace/harness.ts'
import { SILENT_AFTER_MS, step } from './evaluator.ts'
import {
  addMonitor,
  MonitorError,
  monitorProblems,
  type MadeBy,
} from './monitors.ts'
import type { Monitor, NewMonitor } from './index.ts'
import type { NoticeData } from '../rooms/log.ts'

const MINUTE = 60_000
const start = Date.UTC(2026, 11, 16, 9)

/** A monitor on a webhook source's `tank`, for `people`. */
const tankFull = (
  source: string,
  room: number,
  people = ['aidan'],
): NewMonitor => ({
  room: room as never,
  people,
  signals: { tank: { source, path: 'tank' } },
  when: { signal: 'tank', is: 'full' },
  for: 5 * MINUTE,
  notice: { title: 'Tank full', text: 'The dehumidifier tank is full.' },
  proactivity: 'notify',
  tags: ['appliance'],
})

test('a monitor fires once per occurrence, for absorbs flapping, unknown decides nothing, and a restart keeps the window', async () => {
  const clock = fakeClock(start)
  const host = await testHost({ now: clock.now, setTimer: clock.setTimer })
  const workspace = () => host.workspace()
  const familiar = host.familiar()
  const source = await workspace().monitors.sources.add({
    name: 'Home',
    familiars: [familiar.id],
  })
  // Through the route, as a CloudEvent, then directly.
  const response = await createWebhookApi(workspace()).request(
    `/${source.token}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/cloudevents+json' },
      body: JSON.stringify({
        specversion: '1.0',
        type: 'home.tank',
        source: 'ha',
        id: '1',
        data: { tank: 'ok' },
      }),
    },
  )
  expect(response.status).toBe(204)
  const push = async (value: Record<string, string>, at: number) => {
    clock.advanceTo(start + at * MINUTE)
    expect(await workspace().monitors.push(source.token, value)).toBe(true)
  }
  const state = async () => (await host.familiar().monitors.list())[0]?.state

  const { dryRun } = await familiar.monitors.create(
    tankFull(source.id, host.dm().id),
  )
  expect(dryRun).toEqual({ values: { tank: 'ok' }, when: false })

  // Flapping inside `for` never fires; each return starts the window again.
  await push({ tank: 'full' }, 0)
  expect(await state()).toEqual({ status: 'pending', since: start })
  await push({ tank: 'ok' }, 2)
  expect(await state()).toBeUndefined()
  await push({ tank: 'full' }, 3)
  // Unknown (the path picks nothing) neither ends nor restarts the window.
  await push({ humidity: '60' }, 4)
  await push({ tank: 'full' }, 5)
  expect(await state()).toEqual({
    status: 'pending',
    since: start + 3 * MINUTE,
  })

  // A restart mid-window reconciles from what's stored, and the window
  // ends when it would have.
  clock.advanceTo(start + 6 * MINUTE)
  await host.reopen()
  expect(await state()).toEqual({
    status: 'pending',
    since: start + 3 * MINUTE,
  })
  clock.advanceTo(start + 8 * MINUTE)
  await expect.poll(state).toMatchObject({ status: 'firing' })
  const first = await state()

  // Firing, neither unknown nor repeats fire again or resolve.
  await push({ humidity: '60' }, 9)
  await push({ tank: 'full' }, 10)
  expect(await state()).toEqual(first)

  // Resolved, the next occurrence is a new one.
  await push({ tank: 'ok' }, 11)
  expect(await state()).toBeUndefined()
  await push({ tank: 'full' }, 12)
  clock.advanceTo(start + 17 * MINUTE)
  await expect.poll(state).toMatchObject({ status: 'firing' })
  const second = await state()
  expect(second?.status === 'firing' && second.occurrence.id).not.toBe(
    first?.status === 'firing' && first.occurrence.id,
  )
})

/** A printer whose read-only status a test sets, failing when `broken`. */
function printer() {
  const printer = { state: 'printing', broken: false, reads: 0 }
  const server = new Server(
    { name: 'printer', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'printer_status',
        inputSchema: { type: 'object' as const },
        annotations: { readOnlyHint: true },
      },
      { name: 'pause_print', inputSchema: { type: 'object' as const } },
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    if (params.name !== 'printer_status') {
      return { content: [{ type: 'text', text: 'paused' }] }
    }
    printer.reads++
    return printer.broken
      ? { content: [{ type: 'text', text: 'offline' }], isError: true }
      : {
          content: [
            { type: 'text', text: JSON.stringify({ state: printer.state }) },
          ],
        }
  })
  const transport = () => {
    const [client, end] = InMemoryTransport.createLinkedPair()
    void server.connect(end)
    return client
  }
  return { printer, transport }
}

test('monitors on one polled tool share a poller, and a failed read holds their state', async () => {
  const clock = fakeClock(start)
  const { printer: status, transport } = printer()
  const host = await testHost({
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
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

  const failed = (person: string): NewMonitor => ({
    room: host.dm().id,
    people: [person],
    signals: {
      state: { tool: 'mcp__printer__printer_status', args: {}, path: 'state' },
    },
    when: { signal: 'state', is: 'error' },
    notice: { title: 'Print failed', text: 'The print stopped.' },
    actions: [{ label: 'Pause', tool: 'mcp__printer__pause_print', args: {} }],
    proactivity: 'follow-up',
  })
  // Polls only read-only tools, and actions must fit a tool it has.
  await expect(
    familiar.monitors.create({
      ...failed('aidan'),
      signals: {
        state: { tool: 'mcp__printer__pause_print', args: {}, path: '' },
      },
    }),
  ).rejects.toThrow(/can't be read/)
  await expect(
    familiar.monitors.create({
      ...failed('aidan'),
      actions: [{ label: 'Go', tool: 'mcp__printer__nope', args: {} }],
    }),
  ).rejects.toThrow(/not one of this Familiar's tools/)

  const { dryRun } = await familiar.monitors.create(failed('aidan'))
  expect(dryRun).toEqual({ values: { state: 'printing' }, when: false })
  await familiar.monitors.create(failed('sam'))
  const states = async () =>
    (await familiar.monitors.list()).map((monitor) => monitor.state?.status)

  // One poller for both: one read a minute, beyond the dry runs' (the
  // refused action's monitor was read too, to find every problem).
  await expect.poll(() => status.reads).toBe(4)
  status.state = 'error'
  clock.advanceTo(start + MINUTE)
  await expect.poll(states).toEqual(['firing', 'firing'])
  expect(status.reads).toBe(5)

  // Unknown resolves nothing, and the source shows it's failing.
  status.broken = true
  status.state = 'printing'
  clock.advanceTo(start + 2 * MINUTE)
  await expect
    .poll(() => Object.values(workspace.monitors.health())[0]?.status)
    .toBe('failing')
  expect(await states()).toEqual(['firing', 'firing'])

  status.broken = false
  clock.advanceTo(start + 3 * MINUTE)
  await expect.poll(states).toEqual([undefined, undefined])
  expect(status.reads).toBe(7)
})

/**
 * A printer whose status and camera are resources clients subscribe to,
 * served in the 2025 era (connected directly) or the 2026 one (through
 * `serveStdio`). `honor: false` acknowledges a 2026 subscription without
 * its URI, as a server that won't tell of it does.
 */
function subscribablePrinter(era: 'legacy' | 'modern', honor = true) {
  const values: Record<string, { state: string }> = {
    'printer://status': { state: 'printing' },
    'printer://camera': { state: 'idle' },
  }
  /** Reads of a URI wait on its gate while one is set. */
  const gates = new Map<string, Promise<void>>()
  /** Legacy subscriptions, by URI, as the server holds them. */
  const subscribed = new Set<string>()
  /** Listing tools fails, so the client's status fails with its transport up. */
  let toolsBroken = false
  const servers = new Set<McpServer>()
  const transports: Transport[] = []
  const make = () => {
    const server = new McpServer(
      { name: 'printer', version: '1.0.0' },
      {
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: true },
        },
      },
    )
    server.server.setRequestHandler('tools/list', () => {
      if (toolsBroken) {
        throw new Error('Tools are broken.')
      }
      return { tools: [] }
    })
    for (const uri of Object.keys(values)) {
      server.registerResource(uri, uri, {}, async (href) => {
        await gates.get(uri)
        return {
          contents: [{ uri: href.href, text: JSON.stringify(values[uri]) }],
        }
      })
    }
    server.server.setRequestHandler('resources/subscribe', ({ params }) => {
      subscribed.add(params.uri)
      return {}
    })
    server.server.setRequestHandler('resources/unsubscribe', ({ params }) => {
      subscribed.delete(params.uri)
      return {}
    })
    servers.add(server)
    server.server.onclose = () => servers.delete(server)
    return server
  }
  return {
    subscribed,
    /** Sets a URI's state without telling anyone. */
    set: (uri: string, state: string) => {
      values[uri] = { state }
    },
    /** Changes a URI's state and tells subscribers, as the server's events would. */
    change: async (uri: string, state: string) => {
      values[uri] = { state }
      for (const server of servers) {
        if (era === 'modern' || subscribed.has(uri)) {
          await server.server.sendResourceUpdated({ uri })
        }
      }
    },
    /** Holds reads of `uri` until the returned function is called. */
    hold: (uri: string) => {
      let release!: () => void
      gates.set(uri, new Promise((resolve) => (release = resolve)))
      return () => {
        gates.delete(uri)
        release()
      }
    },
    /** Fails the client's status, as a 401 would, leaving its transport up. */
    breakTools: async () => {
      toolsBroken = true
      for (const server of servers) {
        await server.server.sendToolListChanged()
      }
    },
    /** Drops the connection from the server's side. */
    drop: () => Promise.all(transports.map((transport) => transport.close())),
    transport: () => {
      const [client, end] = InMemoryTransport.createLinkedPair()
      transports.push(end)
      if (!honor) {
        const send = end.send.bind(end)
        end.send = (message, options) =>
          send(
            'method' in message &&
              message.method === 'notifications/subscriptions/acknowledged'
              ? { ...message, params: { ...message.params, notifications: {} } }
              : message,
            options,
          )
      }
      if (era === 'modern') {
        serveStdio(make, { transport: end })
      } else {
        void make().connect(end)
      }
      return client
    },
  }
}

/** A host connected to `printer`, and a Familiar that uses it. */
async function withPrinter(printer: ReturnType<typeof subscribablePrinter>) {
  const host = await testHost({ mcpStdio: printer.transport })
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
  /** Watches `uri`'s state for `error`. */
  const watch = (uri: string) =>
    familiar.monitors.create({
      room: host.dm().id,
      people: ['aidan'],
      signals: {
        state: { connection: 'printer', resource: uri, path: 'state' },
      },
      when: { signal: 'state', is: 'error' },
      notice: { title: `${uri} failed`, text: 'It stopped.' },
      proactivity: 'notify',
    })
  const health = (uri: string) =>
    workspace.monitors.health()[`resource printer ${uri}`]?.status
  const state = async (id: string) =>
    (await familiar.monitors.list()).find((monitor) => monitor.id === id)?.state
      ?.status
  return { workspace, familiar, watch, health, state }
}

const STATUS = 'printer://status'
const CAMERA = 'printer://camera'

test.each(['legacy', 'modern'] as const)(
  'a monitor on a subscribed resource fires on its notification, holds while the connection is lost, and unsubscribes once removed (%s)',
  async (era) => {
    const printer = subscribablePrinter(era)
    const { workspace, familiar, watch, health, state } =
      await withPrinter(printer)

    const { monitor, dryRun } = await watch(STATUS)
    expect(dryRun).toEqual({ values: { state: 'printing' }, when: false })
    await expect.poll(() => health(STATUS)).toBe('ok')

    // Values arrive as they change: no clock, no poll.
    await printer.change(STATUS, 'error')
    await expect.poll(() => state(monitor.id)).toBe('firing')

    // Lost, it's unknown: the monitor holds, whatever changes meanwhile.
    await printer.drop()
    await expect.poll(() => health(STATUS)).toBe('failing')
    printer.set(STATUS, 'printing')
    expect(await state(monitor.id)).toBe('firing')

    // A new connection subscribes again and reads what it missed.
    await workspace.mcp.reconnect('printer')
    await expect.poll(() => state(monitor.id)).toBeUndefined()
    expect(health(STATUS)).toBe('ok')

    // No monitor reads it: nothing is subscribed, and it has no health.
    await familiar.monitors.remove(monitor.id)
    expect(health(STATUS)).toBeUndefined()
    if (era === 'legacy') {
      await expect.poll(() => printer.subscribed.size).toBe(0)
    }
  },
)

test.each(['lost', 'failed'] as const)(
  'a read under way when the connection is %s brings no value back',
  async (how) => {
    const printer = subscribablePrinter('modern')
    const { workspace, watch, health, state } = await withPrinter(printer)
    const { monitor } = await watch(STATUS)
    await expect.poll(() => health(STATUS)).toBe('ok')

    const release = printer.hold(STATUS)
    await printer.change(STATUS, 'error')
    await (how === 'lost' ? printer.drop() : printer.breakTools())
    await expect.poll(() => health(STATUS)).toBe('failing')
    // The held read answers, but its connected period has ended.
    release()
    await workspace.monitors.settled()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(health(STATUS)).toBe('failing')
    expect(await state(monitor.id)).toBeUndefined()
  },
)

test('a resource watched again is read again, while another is slow to answer', async () => {
  const printer = subscribablePrinter('modern')
  const { familiar, watch, health, state } = await withPrinter(printer)
  await watch(CAMERA)
  const { monitor } = await watch(STATUS)
  await expect.poll(() => health(STATUS)).toBe('ok')

  // The camera's read hangs; the status is stopped and watched again.
  printer.hold(CAMERA)
  await printer.change(CAMERA, 'error')
  await familiar.monitors.remove(monitor.id)
  printer.set(STATUS, 'error')
  const again = await watch(STATUS)
  await expect.poll(() => state(again.monitor.id)).toBe('firing')
})

test("a 2026 server that won't tell of a resource leaves it failing", async () => {
  const printer = subscribablePrinter('modern', false)
  const { watch, health } = await withPrinter(printer)
  await watch(STATUS)
  await expect.poll(() => health(STATUS)).toBe('failing')
})

test('one Familiar watches a signal for a person, checked in the commit that adds the monitor', async () => {
  const host = await testHost()
  const workspace = host.workspace()
  const ada = host.familiar()
  const nova = await workspace.familiars.create({ name: 'Nova' })
  const source = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [ada.id, nova.id],
  })
  const dmOf = async (familiar: FamiliarId) =>
    workspace.rooms.dm(familiar, 'aidan')
  const adaRoom = await dmOf(ada.id)
  const novaRoom = await dmOf(nova.id)

  // Two at once: the commits run one at a time, so exactly one wins.
  const raced = await Promise.allSettled([
    ada.monitors.create(tankFull(source.id, adaRoom)),
    nova.monitors.create(tankFull(source.id, novaRoom)),
  ])
  expect(raced.map(({ status }) => status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ])
  const [winner, loser] =
    raced[0].status === 'fulfilled' ? [ada, nova] : [nova, ada]
  const loserRoom = loser === ada ? adaRoom : novaRoom
  await expect(
    loser.monitors.create(tankFull(source.id, loserRoom)),
  ).rejects.toThrow(/already keeps an eye on that/)

  // Another person, or the signal only as context, is free.
  await loser.monitors.create(tankFull(source.id, loserRoom, ['sam']))
  await loser.monitors.create({
    ...tankFull(source.id, loserRoom),
    signals: {
      tank: { source: source.id, path: 'tank' },
      humidity: { source: source.id, path: 'humidity' },
    },
    when: { signal: 'humidity', above: 70 },
    context: ['tank'],
  })

  // Removing the monitor frees the signal, and leaves a record.
  const [held] = await winner.monitors.list()
  await winner.monitors.remove(held!.id)
  await loser.monitors.create(tankFull(source.id, loserRoom))
})

test('a firing monitor holds while when is unknown, even if resolved holds', () => {
  const monitor = {
    signals: {
      tank: { source: 's', path: 'tank' },
      fan: { source: 's', path: 'fan' },
    },
    when: { signal: 'tank', is: 'full' },
    resolved: { signal: 'fan', is: 'off' },
  } as unknown as Monitor
  const state = {
    status: 'firing' as const,
    occurrence: { id: 'o1', firedAt: 0, values: {} },
  }
  const values: Record<string, string> = { fan: 'off' }
  expect(step(monitor, state, (name) => values[name], new Set(), 1)).toEqual({
    state,
  })
})

test("a firing monitor doesn't resolve while when still holds", () => {
  const monitor = {
    signals: { level: { source: 's', path: 'level' } },
    when: { signal: 'level', above: 1 },
    resolved: { signal: 'level', below: 5 },
  } as unknown as Monitor
  const valueOf = () => 3
  const first = step(monitor, undefined, valueOf, new Set(['level']), 1)
  expect(first.fired).toBeDefined()
  expect(step(monitor, first.state, valueOf, new Set(), 2)).toEqual({
    state: first.state,
  })
})

test("an outside ID never reaches the prototype: __proto__ isn't a monitor", async () => {
  const ada = (await testHost()).familiar()
  await expect(
    ada.monitors.setProactivity('__proto__', 'quiet'),
  ).rejects.toThrow(MonitorError)
  expect(({} as { proactivity?: unknown }).proactivity).toBeUndefined()
})

test("losing a webhook source removes the Familiar's monitors on it, and restoring it brings none back", async () => {
  const host = await testHost()
  const workspace = host.workspace()
  const ada = host.familiar()
  const nova = await workspace.familiars.create({ name: 'Nova' })
  const source = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [ada.id, nova.id],
  })
  const now = (familiar: FamiliarId) =>
    workspace.rooms.dm(familiar, 'aidan').then((room) => ({
      ...tankFull(source.id, room),
      for: undefined,
    }))

  await ada.monitors.create(await now(ada.id))
  await workspace.monitors.sources.grant(source.id, [nova.id])
  expect(await ada.monitors.list()).toEqual([])
  await nova.monitors.create(await now(nova.id))
  await workspace.monitors.sources.grant(source.id, [ada.id, nova.id])
  expect(await ada.monitors.list()).toEqual([])

  await workspace.monitors.push(source.token, { tank: 'full' })
  const [watching] = await nova.monitors.list()
  expect(watching?.state).toMatchObject({ status: 'firing' })
  await workspace.monitors.push(source.token, { tank: 'full', fan: 'on' })
  expect((await nova.monitors.list())[0]?.state).toEqual(watching?.state)
})

test("a Familiar's monitor reads a polled tool only through its own access, and goes with it", async () => {
  const clock = fakeClock(start)
  const { printer: status, transport } = printer()
  const host = await testHost({
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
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
  const ada = host.familiar()
  const nova = await workspace.familiars.create({ name: 'Nova' })
  const failed = async (familiar: FamiliarId, person: string) => ({
    room: await workspace.rooms.dm(familiar, person),
    people: [person],
    signals: {
      state: { tool: 'mcp__printer__printer_status', args: {}, path: 'state' },
    },
    when: { signal: 'state', is: 'error' },
    notice: { title: 'Print failed', text: 'The print stopped.' },
    proactivity: 'notify' as const,
  })
  for (const familiar of [ada, nova]) {
    await familiar.setCapabilities({ mcp: ['printer'] })
  }
  await ada.monitors.create(await failed(ada.id, 'aidan'))
  await nova.monitors.create(await failed(nova.id, 'sam'))
  // Losing the connection removes its monitor, as losing a source does.
  await ada.setCapabilities({ mcp: [] })
  expect(await ada.monitors.list()).toEqual([])

  // A minute per look, so each poller reads whenever its timer is armed.
  status.state = 'error'
  await expect
    .poll(async () => {
      clock.advanceTo(clock.now() + MINUTE)
      return (await nova.monitors.list())[0]?.state?.status
    })
    .toBe('firing')
  // And removing the connection removes everyone's.
  await workspace.mcp.remove('printer')
  expect(await nova.monitors.list()).toEqual([])
})

test("a monitor can't poll a tool from a connection its Familiar doesn't use, nor an automatic one a connection off this network, checked in the commit that adds it", async () => {
  const host = await testHost()
  const { id } = host.familiar()
  const room = host.dm().id
  await host.dismiss()
  const harness = await Harness.open(
    host.storage,
    harnessOptions(
      {
        models: host.models,
        chatModel: { provider: 'faux', modelId: 'faux-1' },
        modelChoices: [],
      },
      createRegistry(),
      64_000,
    ),
    BACKGROUND_CONTEXT,
  )
  const polling = (uses: boolean, by: MadeBy = 'chat', local = false) =>
    harness.commit(
      (tx) =>
        addMonitor(
          tx,
          id,
          {
            room,
            people: ['aidan'],
            signals: {
              state: { tool: 'mcp__printer__status', args: {}, path: 'state' },
            },
            when: { signal: 'state', is: 'error' },
            notice: { title: 'Print failed', text: 'The print stopped.' },
            proactivity: 'notify',
          },
          0,
          {
            uses: async (_tx, _familiar, connection) =>
              uses && connection === 'printer',
            read: () => undefined,
            local: async () => local,
            by,
          },
        ),
      BACKGROUND_CONTEXT,
    )
  try {
    await expect(polling(false)).rejects.toThrow(MonitorError)
    await expect(polling(false)).rejects.toThrow(/isn't from a connection/)
    // Unasked, a call a minute only goes to this machine or its network.
    await expect(polling(true, 'step')).rejects.toThrow(MonitorError)
    await expect(polling(true, 'step', true)).resolves.toMatchObject({
      familiar: id,
    })
    await expect(polling(true)).resolves.toMatchObject({ familiar: id })
  } finally {
    await harness.close(BACKGROUND_CONTEXT)
  }
})

test("a follow-up monitor's silent source is told of once per silence, across a restart", async () => {
  const clock = fakeClock(start)
  const { printer: status, transport } = printer()
  const host = await testHost({
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
  })
  const workspace = () => host.workspace()
  await workspace().mcp.add({
    name: 'printer',
    transport: { type: 'stdio', command: 'printer', args: [] },
  })
  await expect
    .poll(async () => {
      const [connection] = await workspace().connections.list()
      return connection?.kind === 'mcp' && connection.status.type
    })
    .toBe('connected')
  await host.familiar().setCapabilities({ mcp: ['printer'] })
  await host.familiar().monitors.create({
    room: host.dm().id,
    people: ['aidan'],
    signals: {
      state: { tool: 'mcp__printer__printer_status', args: {}, path: 'state' },
    },
    when: { signal: 'state', is: 'error' },
    notice: { title: 'Print failed', text: 'The print stopped.' },
    proactivity: 'follow-up',
  })
  const silent = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items.flatMap(
      ({ kind, data }) =>
        kind === 'familiar.notice' && (data as NoticeData).silent
          ? [(data as NoticeData).silent]
          : [],
    )
  /** Moves the clock on a minute at a time, each poll read and evaluated. */
  const wait = async (ms: number) => {
    const end = clock.now() + ms
    while (clock.now() < end) {
      clock.advanceTo(Math.min(end, clock.now() + MINUTE))
      await workspace().monitors.settled()
    }
  }

  status.broken = true
  await wait(MINUTE)
  const since = clock.now()
  await wait(SILENT_AFTER_MS - MINUTE)
  expect(await silent()).toEqual([])
  await wait(MINUTE)
  await expect.poll(silent).toEqual([since])

  // Still silent after a restart: nothing new.
  await host.reopen()
  await wait(2 * SILENT_AFTER_MS)
  expect(await silent()).toEqual([since])

  // Heard from, then silent again: a new silence.
  status.broken = false
  await wait(MINUTE)
  status.broken = true
  await wait(MINUTE + SILENT_AFTER_MS)
  await expect.poll(async () => (await silent()).length).toBe(2)
})

test('a monitor is refused with every problem at once, each with its field', async () => {
  const host = await testHost()
  const source = await host.workspace().monitors.sources.add({
    name: 'Home',
    familiars: [host.familiar().id],
  })
  const refused = await host
    .familiar()
    .monitors.create({
      ...tankFull(source.id, host.dm().id),
      signals: {
        tank: { source: source.id, path: 'tank' },
        Fan: { source: source.id, path: 'fan' },
      },
      when: {
        all: [
          { signal: 'tank', is: 'full' },
          { signal: 'fan', above: 'x' as never },
        ],
      },
      notice: { title: '', text: 'The dehumidifier tank is full.' },
      proactivity: 'loud' as never,
    })
    .catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(MonitorError)
  expect((refused as MonitorError).problems).toEqual([
    expect.objectContaining({ code: 'name', path: 'signals.Fan' }),
    expect.objectContaining({
      code: 'unknown_signal',
      path: 'when.all[1].signal',
    }),
    expect.objectContaining({ code: 'shape', path: 'when.all[1].above' }),
    expect.objectContaining({ code: 'shape', path: 'notice.title' }),
    expect.objectContaining({ code: 'shape', path: 'proactivity' }),
  ])
})

test('a path that picks nothing in a value is refused with what is there, and nothing is announced', async () => {
  let source = ''
  const results: string[] = []
  const host = await testHost({
    models: scriptedModels((request) => {
      if (request.type === 'memory') {
        return keepNothing(request.call)
      }
      if (request.type === 'message') {
        const watch = {
          title: 'Tank full',
          text: 'The dehumidifier tank is full.',
          announce: "I'll watch the tank.",
          signals: { tank: { source, path: 'state.tank' } },
          when: { signal: 'tank', is: 'full' },
          proactivity: 'notify',
        }
        return fauxAssistantMessage(
          [
            fauxToolCall('codemode', {
              code: `await tools.monitors__watch(${JSON.stringify(watch)})`,
            }),
          ],
          { stopReason: 'toolUse' },
        )
      }
      if (request.type === 'tool-result') {
        results.push(request.output)
      }
      return fauxAssistantMessage('Done.')
    }),
  })
  const workspace = host.workspace()
  const added = await workspace.monitors.sources.add({
    name: 'Home',
    familiars: [host.familiar().id],
  })
  source = added.id
  await workspace.monitors.push(added.token, {
    state: { level: 80, full: false, updated: '09:00' },
  })

  await host.say('Tell me when the tank is full.')
  expect(results.join('\n')).toContain(
    'signals.tank.path: `state.tank` not found; `state` has "level", "full", "updated".',
  )
  expect(await host.familiar().monitors.list()).toEqual([])
  const notices = (
    await host.dm().history({ order: 'ascending' }, 100)
  ).items.filter((entry) => entry.kind === 'familiar.notice')
  expect(notices).toEqual([])
})

test('a monitor that ends goes without a stop: after its first notice, or at its time', async () => {
  const clock = fakeClock(start)
  const host = await testHost({ now: clock.now, setTimer: clock.setTimer })
  const workspace = () => host.workspace()
  const familiar = host.familiar()
  const source = await workspace().monitors.sources.add({
    name: 'Home',
    familiars: [familiar.id],
  })
  await workspace().monitors.push(source.token, { tank: 'ok' })
  const once = await familiar.monitors.create({
    ...tankFull(source.id, host.dm().id),
    for: 0,
    ends: 'first',
  })
  const until = await familiar.monitors.create({
    ...tankFull(source.id, host.dm().id, ['sam']),
    ends: start + 60 * MINUTE,
  })
  const ids = async () =>
    (await familiar.monitors.list()).map(({ id }) => id).sort()
  expect(await ids()).toEqual([once.monitor.id, until.monitor.id].sort())

  await workspace().monitors.push(source.token, { tank: 'full' })
  await expect.poll(ids).toEqual([until.monitor.id])
  const notices = (await host.dm().history({ order: 'ascending' }, 100)).items
    .filter(({ kind }) => kind === 'familiar.notice')
    .map(({ data }) => (data as NoticeData).text)
  expect(notices).toContain('The dehumidifier tank is full.')

  clock.advanceTo(start + 60 * MINUTE)
  await workspace().monitors.settled()
  await expect.poll(ids).toEqual([])
  // Neither is a stop: both can be watched again unasked.
  const watch = await host.familiar().monitors.watch()
  await watch.stop()
  expect(watch.value?.removed).toEqual([])
})

test('a condition keyed by its signal is refused with the test it meant, written out', () => {
  const messages = monitorProblems({
    room: 1 as never,
    people: ['aidan'],
    signals: { washing: { source: 'home', path: 'state' } },
    when: { washing: 'finished' } as never,
    resolved: { washing: { signal: 'washing', is: 'idle' } } as never,
    notice: { title: 'Washing', text: 'The washing is done.' },
    proactivity: 'notify',
  }).map(({ path, message }) => [path, message.split(': ').at(-1)])
  expect(messages).toEqual([
    ['when', '{"signal":"washing","is":"finished"}.'],
    ['resolved', '{"signal":"washing","is":"idle"}.'],
  ])
})
