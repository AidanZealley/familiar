import {
  InMemoryTransport,
  McpServer,
  type Transport,
} from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { expect, test } from 'vitest'
import { createWebhookApi } from '../http/index.ts'
import { fauxAssistantMessage, fauxToolCall } from '../models/faux.ts'
import { keepNothing, scriptedModels } from '../models/scripted.ts'
import { fakeClock, homeWebhook, testHost } from '../testing.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { SILENT_AFTER_MS } from './evaluator.ts'
import { MonitorError } from './monitors.ts'
import { monitorProblems } from './validation.ts'
import type { NewMonitor } from './index.ts'
import type { NoticeData, RepeatsData } from '../rooms/log.ts'

const MINUTE = 60_000
const isFull = {
  kind: 'state',
  when: { signal: 'tank', is: 'full' },
} as const
const start = Date.UTC(2026, 11, 16, 9)

/** A monitor on a webhook's `tank`, for `people`. */
const tankFull = (
  webhook: string,
  room: number,
  people = ['aidan'],
): NewMonitor => ({
  room: room as never,
  people,
  signals: { tank: { webhook, path: 'tank' } },
  trigger: { ...isFull, for: 5 * MINUTE },
  notice: { title: 'Tank full', text: 'The dehumidifier tank is full.' },
  proactivity: 'notify',
  tags: ['appliance'],
})

test('a monitor fires once per occurrence, for absorbs flapping, unknown decides nothing, and a restart keeps the window', async () => {
  const clock = fakeClock(start)
  const host = await testHost({ now: clock.now, setTimer: clock.setTimer })
  const workspace = () => host.workspace()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  // Through the route, as a CloudEvent, then directly.
  const response = await createWebhookApi(workspace()).request(
    `/${webhook.token}`,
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
    expect(await webhook.send(value)).toBe('stored')
  }
  const state = async () => (await host.familiar().monitors.list())[0]?.state

  const created = await familiar.monitors.create(
    tankFull(webhook.id, host.dm().id),
  )
  expect(created).toMatchObject({ values: { tank: 'ok' }, holds: false })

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
  /** Reading a resource fails, as when the printer behind it is off. */
  let readsBroken = false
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
        if (readsBroken) {
          throw new Error('The printer is off.')
        }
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
    breakReads: (broken: boolean) => {
      readsBroken = broken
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
async function withPrinter(
  printer: ReturnType<typeof subscribablePrinter>,
  options: Parameters<typeof testHost>[0] = {},
) {
  const host = await testHost({ ...options, mcpStdio: printer.transport })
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
  expect(await workspace.connections.list()).toMatchObject([
    { pushesUpdates: true },
  ])
  const familiar = host.familiar()
  await familiar.setCapabilities({ mcp: ['printer'] })
  /** Watches `uri`'s state for `error`. */
  const watch = (
    uri: string,
    proactivity: NewMonitor['proactivity'] = 'notify',
  ) =>
    familiar.monitors.create({
      room: host.dm().id,
      people: ['aidan'],
      signals: {
        state: { connection: 'printer', resource: uri, path: 'state' },
      },
      trigger: { kind: 'state', when: { signal: 'state', is: 'error' } },
      notice: { title: `${uri} failed`, text: 'It stopped.' },
      proactivity,
    })
  const health = (uri: string) =>
    host.workspace().monitors.health()[`resource printer ${uri}`]?.status
  const state = async (id: string) =>
    (await familiar.monitors.list()).find((monitor) => monitor.id === id)?.state
      ?.status
  return { host, workspace, familiar, watch, health, state }
}

const STATUS = 'printer://status'
const CAMERA = 'printer://camera'

test.each(['legacy', 'modern'] as const)(
  'a monitor on a subscribed resource fires on its notification, holds while the connection is lost, and unsubscribes once removed (%s)',
  async (era) => {
    const printer = subscribablePrinter(era)
    const { workspace, familiar, watch, health, state } =
      await withPrinter(printer)

    const created = await watch(STATUS)
    expect(created).toMatchObject({
      values: { state: 'printing' },
      holds: false,
    })
    const { monitor } = created
    await expect.poll(() => health(STATUS)).toBe('ok')

    // Values arrive as they change.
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

test('one Familiar watches a firing condition for a person, checked in the commit that adds the monitor', async () => {
  const host = await testHost()
  const workspace = host.workspace()
  const ada = host.familiar()
  const nova = await workspace.familiars.create({ name: 'Nova' })
  const webhook = await homeWebhook(host, ada.id, nova.id)
  const dmOf = async (familiar: FamiliarId) =>
    workspace.rooms.dm(familiar, 'aidan')
  const adaRoom = await dmOf(ada.id)
  const novaRoom = await dmOf(nova.id)

  // Two at once: the commits run one at a time, so exactly one wins.
  const raced = await Promise.allSettled([
    ada.monitors.create(tankFull(webhook.id, adaRoom)),
    nova.monitors.create(tankFull(webhook.id, novaRoom)),
  ])
  expect(raced.map(({ status }) => status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ])
  const [winner, loser] =
    raced[0].status === 'fulfilled' ? [ada, nova] : [nova, ada]
  const loserRoom = loser === ada ? adaRoom : novaRoom
  // Renaming the signal doesn't change the rule. Changing the value or duration does.
  const tank = tankFull(webhook.id, loserRoom)
  await expect(
    loser.monitors.create({
      ...tank,
      signals: { level: { webhook: webhook.id, path: 'tank' } },
      trigger: {
        kind: 'state',
        when: { signal: 'level', is: 'full' },
        for: 5 * MINUTE,
      },
    }),
  ).rejects.toThrow(/already keeps an eye on that/)
  await loser.monitors.create({ ...tank, trigger: isFull })
  await loser.monitors.create({
    ...tank,
    trigger: {
      kind: 'state',
      when: { signal: 'tank', is: 'empty' },
      for: 5 * MINUTE,
    },
  })

  // Another person, or the signal only as context, is free.
  await loser.monitors.create(tankFull(webhook.id, loserRoom, ['sam']))
  await loser.monitors.create({
    ...tank,
    signals: {
      tank: { webhook: webhook.id, path: 'tank' },
      humidity: { webhook: webhook.id, path: 'humidity' },
    },
    trigger: { kind: 'state', when: { signal: 'humidity', above: 70 } },
    context: ['tank'],
  })

  // Removing the monitor frees the signal, and leaves a record.
  const [held] = await winner.monitors.list()
  await winner.monitors.remove(held!.id)
  await loser.monitors.create(tankFull(webhook.id, loserRoom))
})

test('resolution waits for a known false trigger even when the recovery condition holds', async () => {
  const host = await testHost()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    signals: {
      level: { webhook: webhook.id, path: 'level' },
      fan: { webhook: webhook.id, path: 'fan' },
    },
    trigger: {
      kind: 'state',
      when: { signal: 'level', above: 1 },
      resolved: { signal: 'fan', is: 'off' },
    },
  })
  const state = async () => (await familiar.monitors.list())[0]?.state
  await webhook.send({ level: 3, fan: 'on' })
  const first = await state()
  expect(first?.status).toBe('firing')
  await webhook.send({ level: 3, fan: 'off' })
  expect(await state()).toEqual(first)
  await webhook.send({ fan: 'off' })
  expect(await state()).toEqual(first)
  await webhook.send({ level: 0, fan: 'off' })
  expect(await state()).toBeUndefined()
})

test('changed fires on successive changes to a known value, once per change', async () => {
  const host = await testHost()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    trigger: { kind: 'state', when: { signal: 'tank', changed: true } },
  })
  await webhook.send({ tank: 'empty' })
  await webhook.send({ tank: 'full' })
  await webhook.send({ tank: 'empty' })
  await webhook.send({ tank: 'empty', fan: 'on' })
  await webhook.send({ tank: 'empty', fan: 'on' })
  const notices = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items
      .filter(({ kind }) => kind === 'familiar.notice')
      .map(({ data }) => (data as NoticeData).values.tank)
  await expect.poll(notices).toEqual(['full', 'empty'])
})

test("an outside ID never reaches the prototype: __proto__ isn't a monitor", async () => {
  const ada = (await testHost()).familiar()
  await expect(
    ada.monitors.setProactivity('__proto__', 'quiet'),
  ).rejects.toThrow(MonitorError)
  expect(({} as { proactivity?: unknown }).proactivity).toBeUndefined()
})

test("switching a webhook off removes the Familiar's monitors on it, and switching it on brings none back", async () => {
  const host = await testHost()
  const workspace = host.workspace()
  const ada = host.familiar()
  const nova = await workspace.familiars.create({ name: 'Nova' })
  const webhook = await homeWebhook(host, ada.id, nova.id)
  const now = (familiar: FamiliarId) =>
    workspace.rooms.dm(familiar, 'aidan').then((room) => ({
      ...tankFull(webhook.id, room),
      trigger: isFull,
    }))

  await ada.monitors.create(await now(ada.id))
  await workspace.monitors.webhooks.use(webhook.id, ada.id, false)
  expect(await ada.monitors.list()).toEqual([])
  await nova.monitors.create(await now(nova.id))
  await workspace.monitors.webhooks.use(webhook.id, ada.id, true)
  expect(await ada.monitors.list()).toEqual([])

  await webhook.send({ tank: 'full' })
  const [watching] = await nova.monitors.list()
  expect(watching?.state).toMatchObject({ status: 'firing' })
  await webhook.send({ tank: 'full', fan: 'on' })
  expect((await nova.monitors.list())[0]?.state).toEqual(watching?.state)
})

test('a monitor needs a connection its Familiar uses, and goes with it', async () => {
  const printer = subscribablePrinter('modern')
  const { host, familiar, watch } = await withPrinter(printer)
  await watch(STATUS)

  await familiar.setCapabilities({ plugins: [] })
  expect(await familiar.monitors.list()).toHaveLength(1)
  await familiar.setCapabilities({ mcp: [] })
  expect(await familiar.monitors.list()).toEqual([])
  await expect(watch(STATUS)).rejects.toThrow(/isn't from a connection/)

  await familiar.setCapabilities({ mcp: ['printer'] })
  await watch(STATUS)
  expect(host.workspace().mcp.monitorCount('printer')).toBe(1)
  await host.workspace().mcp.remove('printer')
  expect(await familiar.monitors.list()).toEqual([])
})

test("a silent resource is told of once per silence, across a restart, and a webhook's silence never", async () => {
  const clock = fakeClock(start)
  const printer = subscribablePrinter('modern')
  const { host, watch, health } = await withPrinter(printer, {
    now: clock.now,
    setTimer: clock.setTimer,
  })
  await watch(STATUS, 'follow-up')
  const webhook = await homeWebhook(host, host.familiar().id)
  await host.familiar().monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    proactivity: 'follow-up',
  })
  await expect.poll(() => health(STATUS)).toBe('ok')
  const silent = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items.flatMap(
      ({ kind, data }) =>
        kind === 'familiar.notice' ? [(data as NoticeData).silent] : [],
    )
  const wait = async (ms: number) => {
    clock.advanceTo(clock.now() + ms)
    await host.workspace().monitors.settled()
  }
  const fail = async (broken: boolean) => {
    printer.breakReads(broken)
    await printer.change(STATUS, 'printing')
    await expect.poll(() => health(STATUS)).toBe(broken ? 'failing' : 'ok')
  }

  await wait(MINUTE)
  await fail(true)
  const since = clock.now()
  await wait(SILENT_AFTER_MS - 1)
  expect(await silent()).toEqual([])
  await wait(1)
  await expect.poll(silent).toEqual([since])

  // Still silent after a restart: nothing new.
  await host.reopen()
  await expect.poll(() => health(STATUS)).toBe('failing')
  await wait(2 * SILENT_AFTER_MS)
  expect(await silent()).toEqual([since])

  // Heard from, then silent again: a new silence.
  await fail(false)
  await fail(true)
  await wait(SILENT_AFTER_MS)
  await expect.poll(async () => (await silent()).length).toBe(2)
})

test('a lost connection is one notice for the follow-up monitors on it, and none for the rest', async () => {
  const clock = fakeClock(start)
  const printer = subscribablePrinter('modern')
  const { host, familiar, watch, health } = await withPrinter(printer, {
    now: clock.now,
    setTimer: clock.setTimer,
  })
  await watch(STATUS, 'follow-up')
  await watch(CAMERA, 'follow-up')
  await familiar.monitors.create({
    room: host.dm().id,
    people: ['aidan'],
    signals: {
      state: { connection: 'printer', resource: STATUS, path: 'state' },
    },
    trigger: { kind: 'state', when: { signal: 'state', is: 'done' } },
    notice: { title: 'Print done', text: 'It finished.' },
    proactivity: 'notify',
  })
  await expect.poll(() => health(STATUS)).toBe('ok')
  await expect.poll(() => health(CAMERA)).toBe('ok')
  const notices = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items.flatMap(
      ({ kind, data }) =>
        kind === 'familiar.notice' ? [data as NoticeData] : [],
    )

  await printer.drop()
  await expect.poll(() => health(STATUS)).toBe('failing')
  await expect.poll(() => health(CAMERA)).toBe('failing')
  const since = clock.now()
  clock.advanceTo(since + SILENT_AFTER_MS)
  await host.workspace().monitors.settled()
  await expect.poll(notices).toMatchObject([
    {
      silent: since,
      title: 'printer',
      affects: [`${STATUS} failed`, `${CAMERA} failed`],
    },
  ])

  // Days later, still off: nothing more, whatever the other monitor missed.
  clock.advanceTo(since + 3 * 24 * 60 * MINUTE)
  await host.workspace().monitors.settled()
  expect(await notices()).toHaveLength(1)
})

test('a monitor is refused with every problem at once, each with its field', async () => {
  const host = await testHost()
  const webhook = await homeWebhook(host, host.familiar().id)
  const refused = await host
    .familiar()
    .monitors.create({
      ...tankFull(webhook.id, host.dm().id),
      signals: {
        tank: { webhook: webhook.id, path: 'tank' },
        Fan: { webhook: webhook.id, path: 'fan' },
      },
      trigger: {
        kind: 'state',
        when: {
          all: [
            { signal: 'tank', is: 'full' },
            { signal: 'fan', above: 'x' as never },
          ],
        },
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
      path: 'trigger.when.all[1].signal',
    }),
    expect.objectContaining({
      code: 'shape',
      path: 'trigger.when.all[1].above',
    }),
    expect.objectContaining({ code: 'shape', path: 'notice.title' }),
    expect.objectContaining({ code: 'shape', path: 'proactivity' }),
  ])
})

test('a path that picks nothing in a value is refused with what is there, and nothing is posted', async () => {
  let webhook = ''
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
          signals: { tank: { webhook, path: 'state.tank' } },
          trigger: { kind: 'state', when: { signal: 'tank', is: 'full' } },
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
  const added = await homeWebhook(host, host.familiar().id)
  webhook = added.id
  await added.send({
    state: { level: 80, full: false, updated: '09:00' },
  })

  await host.say('Tell me when the tank is full.')
  const feedback = results.join('\n')
  expect(feedback).toContain('signals.tank.path')
  expect(feedback).toContain('state.tank')
  expect(feedback).toContain('"level"')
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
  const webhook = await homeWebhook(host, familiar.id)
  await webhook.send({ tank: 'ok' })
  const once = await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    trigger: isFull,
    ends: 'first',
  })
  const until = await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id, ['sam']),
    ends: start + 60 * MINUTE,
  })
  const ids = async () =>
    (await familiar.monitors.list()).map(({ id }) => id).sort()
  expect(await ids()).toEqual([once.monitor.id, until.monitor.id].sort())

  await webhook.send({ tank: 'full' })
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

test('a monitor whose end passed while Familiar was down ends without firing', async () => {
  const clock = fakeClock(start)
  const host = await testHost({ now: clock.now, setTimer: clock.setTimer })
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  await familiar.monitors.create({
    ...tankFull(webhook.id, host.dm().id),
    ends: start + 10 * MINUTE,
  })
  await webhook.send({ tank: 'full' })

  // Its `for` is done too by then, at 5 minutes.
  await host.reopen({}, async () => clock.advanceTo(start + 20 * MINUTE))
  await host.workspace().monitors.settled()
  expect(await host.familiar().monitors.list()).toEqual([])
  expect((await host.dm().history({ order: 'ascending' }, 100)).items).toEqual(
    [],
  )
})

test('a condition keyed by its signal is refused with the test it meant, written out', () => {
  const messages = monitorProblems({
    room: 1 as never,
    people: ['aidan'],
    signals: { washing: { webhook: 'home', path: 'state' } },
    trigger: {
      kind: 'state',
      when: { washing: 'finished' } as never,
      resolved: { washing: { signal: 'washing', is: 'idle' } } as never,
    },
    notice: { title: 'Washing', text: 'The washing is done.' },
    proactivity: 'notify',
  })
  expect(messages[0]?.message).toContain('"signal":"washing"')
  expect(messages[0]?.message).toContain('"is":"finished"')
  expect(messages[1]?.message).toContain('"is":"idle"')
})

/** Tells `person` of each message to `webhook` whose project `is` down. */
const down = (webhook: string, room: number, project?: string): NewMonitor => ({
  room: room as never,
  people: ['aidan'],
  signals: {
    project: { webhook, path: 'project' },
    state: { webhook, path: 'state' },
  },
  trigger: {
    kind: 'event',
    on: { webhook },
    match: {
      all: [
        { signal: 'state', is: 'down' },
        ...(project ? [{ signal: 'project', is: project }] : []),
      ],
    },
  },
  notice: { title: `${project ?? 'Something'} is down`, text: 'It went down.' },
  proactivity: 'notify',
})

test('an event fires on each POST, a repeat is counted on its notice, and neither PUT nor a restart fires one', async () => {
  const clock = fakeClock(start)
  const host = await testHost({ now: clock.now, setTimer: clock.setTimer })
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  await familiar.monitors.create(down(webhook.id, host.dm().id))
  const said = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items.flatMap(
      ({ kind, data }) =>
        kind === 'familiar.notice'
          ? [(data as NoticeData).values.project]
          : kind === 'familiar.repeats'
            ? [(data as RepeatsData).count]
            : [],
    )

  const send = async (method: 'PUT' | 'POST', project: string) => {
    const response = await createWebhookApi(host.workspace()).request(
      `/${webhook.token}`,
      {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project, state: 'down' }),
      },
    )
    expect(response.status).toBe(204)
  }
  await send('PUT', 'nas')
  expect(
    await host.workspace().monitors.webhooks.values(webhook.id),
  ).toMatchObject([{ value: { project: 'nas', state: 'down' } }])
  expect((await familiar.monitors.list())[0]?.state).toBeUndefined()
  // Another kind of message, with nothing the match reads.
  await webhook.send({ ping: true })
  await send('POST', 'nas')
  await send('POST', 'blog')
  clock.advanceTo(start + 0.9 * MINUTE)
  await send('POST', 'nas')

  // The run goes on after a restart, which fires nothing itself.
  await host.reopen()
  clock.advanceTo(start + 1.8 * MINUTE)
  await send('POST', 'nas')
  await expect.poll(said).toEqual(['nas', 'blog'])
  clock.advanceTo(start + 2.8 * MINUTE)
  await expect.poll(said).toEqual(['nas', 'blog', 3])

  // Over: the next is told of anew.
  await send('POST', 'nas')
  await expect.poll(said).toEqual(['nas', 'blog', 3, 'nas'])
})

test("a notice's count goes to its room, though that's archived, when its monitor is stopped, and one that never went out has none", async () => {
  const host = await testHost()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  const { rooms } = host.workspace()
  const room = await rooms.create({ name: 'Den', familiars: [familiar.id] })
  const { monitor } = await familiar.monitors.create(down(webhook.id, room))
  const kinds = async (id = room) =>
    (
      await (await rooms.get(id))!.history({ order: 'ascending' }, 100)
    ).items.map(({ kind }) => kind)

  // Two runs, which the stop closes together.
  for (const project of ['nas', 'blog', 'nas', 'blog']) {
    await webhook.send({ project, state: 'down' })
  }
  await expect
    .poll(() => kinds())
    .toEqual(['familiar.notice', 'familiar.notice'])
  await rooms.archive(room)
  await familiar.monitors.remove(monitor.id)
  await expect
    .poll(() => kinds())
    .toEqual([
      'familiar.notice',
      'familiar.notice',
      'familiar.repeats',
      'familiar.repeats',
    ])
  expect(await kinds(host.dm().id)).toEqual([])
})

test("a subject's value is its own: a state reads one, an event hears one, and context reads another", async () => {
  const host = await testHost()
  const familiar = host.familiar()
  const webhook = await homeWebhook(host, familiar.id)
  const room = host.dm().id
  const send = (subject: string, state: string) =>
    webhook.send({ state }, { subject })
  await send('person.aidan', 'home')
  await send('lock.door', 'locked')

  const signal = (subject: string) => ({
    webhook: webhook.id,
    subject,
    path: 'state',
  })
  const base = { ...tankFull(webhook.id, room), proactivity: 'quiet' as const }
  const state = await familiar.monitors.create({
    ...base,
    signals: { who: signal('person.aidan') },
    trigger: { kind: 'state', when: { signal: 'who', is: 'away' } },
  })
  const event = await familiar.monitors.create({
    ...base,
    signals: { door: signal('lock.door'), who: signal('person.aidan') },
    trigger: {
      kind: 'event',
      on: { webhook: webhook.id, subject: 'lock.door' },
      match: { signal: 'door', is: 'unlocked' },
    },
    context: ['who'],
  })
  expect(event).toMatchObject({ values: { door: 'locked', who: 'home' } })
  // One it has never told of is refused, naming those it has.
  await expect(
    familiar.monitors.create({
      ...base,
      signals: { tank: signal('sensor.tank') },
    }),
  ).rejects.toThrow('it has told of "person.aidan", "lock.door"')

  const status = async (id: string) =>
    (await familiar.monitors.list()).find((monitor) => monitor.id === id)?.state
      ?.status
  await send('lock.door', 'unlocked')
  expect(await status(state.monitor.id)).toBeUndefined()
  expect(await status(event.monitor.id)).toBe('repeating')
  await send('person.aidan', 'away')
  expect(await status(state.monitor.id)).toBe('firing')
})

test('two events on one webhook are different things: one watched or stopped leaves the other free', async () => {
  const host = await testHost()
  const ada = host.familiar()
  const nova = await host.workspace().familiars.create({ name: 'Nova' })
  const webhook = await homeWebhook(host, ada.id, nova.id)
  const room = await host.workspace().rooms.dm(nova.id, 'aidan')
  const blog = await ada.monitors.create(down(webhook.id, host.dm().id, 'blog'))
  await expect(
    nova.monitors.create(down(webhook.id, room, 'blog')),
  ).rejects.toThrow(/already keeps an eye on that/)
  await nova.monitors.create(down(webhook.id, room, 'nas'))
  // The order of a match's parts makes it no other thing.
  const reversed = down(webhook.id, room, 'blog')
  const { trigger } = reversed
  if (trigger.kind === 'event' && trigger.match && 'all' in trigger.match) {
    trigger.match.all.reverse()
  }
  await expect(nova.monitors.create(reversed)).rejects.toThrow(
    /already keeps an eye on that/,
  )
  await ada.monitors.remove(blog.monitor.id)
  await nova.monitors.create(reversed)
  expect(await nova.monitors.list()).toHaveLength(2)
})
