import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createHttpApi } from '../http/index.ts'
import {
  definePlugin,
  defineTool,
  familiar,
  schema,
  type FamiliarPlugin,
} from '../index.ts'
import { homeWebhook, testHost } from '../testing.ts'
import type { LiveSource, LiveUpdate } from './index.ts'

const STATUS = 'home://printer'

/**
 * A home with a printer whose status is a resource clients subscribe to,
 * and a shopping list that only tools reach.
 */
function home() {
  let status = 'printing'
  let broken = false
  const list = ['Milk']
  const calls: string[] = []
  const subscriptions: string[] = []
  const servers = new Set<Server>()
  const transport = () => {
    const server = new Server(
      { name: 'home', version: '1.0.0' },
      { capabilities: { tools: {}, resources: { subscribe: true } } },
    )
    const inputSchema = { type: 'object' as const }
    server.setRequestHandler('tools/list', () => ({
      tools: [
        { name: 'list', inputSchema, annotations: { readOnlyHint: true } },
        { name: 'add', inputSchema },
      ],
    }))
    server.setRequestHandler('tools/call', ({ params }) => {
      calls.push(params.name)
      if (params.name === 'add') {
        list.push(String(params.arguments?.name))
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(list) }],
        ...(broken && { isError: true }),
      }
    })
    server.setRequestHandler('resources/list', () => ({
      resources: [{ uri: STATUS, name: 'Printer' }],
    }))
    server.setRequestHandler('resources/read', ({ params }) => ({
      contents: [{ uri: params.uri, text: JSON.stringify({ status }) }],
    }))
    server.setRequestHandler('resources/subscribe', () => {
      subscriptions.push('on')
      return {}
    })
    server.setRequestHandler('resources/unsubscribe', () => {
      subscriptions.push('off')
      return {}
    })
    servers.add(server)
    server.onclose = () => servers.delete(server)
    const [client, end] = InMemoryTransport.createLinkedPair()
    void server.connect(end)
    return client
  }
  return {
    transport,
    calls,
    subscriptions,
    breakTools: (value: boolean) => {
      broken = value
    },
    print: async (next: string) => {
      status = next
      for (const server of servers) {
        await server.sendResourceUpdated({ uri: STATUS })
      }
    },
  }
}

async function setup(plugins: FamiliarPlugin[] = []) {
  const server = home()
  const host = await testHost({ mcpStdio: server.transport, plugins })
  const workspace = host.workspace()
  await workspace.mcp.add({
    name: 'home',
    transport: { type: 'stdio', command: 'home', args: [] },
  })
  await expect
    .poll(async () => {
      const found = await workspace.connections.list()
      const server = found.find((connection) => connection.kind === 'mcp')
      return server?.status.type
    })
    .toBe('connected')
  const familiar = host.familiar()
  await familiar.setCapabilities({ mcp: ['home'] })
  /** Watches `source`, collecting what's heard: values, or problems' text. */
  const watch = (source: LiveSource, room = host.dm().id) => {
    const heard: unknown[] = []
    const stop = workspace.live.watch(
      { room, familiar: familiar.id, source },
      (update) => heard.push('problem' in update ? update : update.value),
    )
    onTestFinished(stop)
    return { heard, stop }
  }
  return { ...server, host, workspace, familiar, watch }
}

const printer: LiveSource = { connection: 'home', resource: STATUS }
const shopping: LiveSource = { tool: 'mcp__home__list', args: {} }

test('everyone watching a resource, monitors included, shares one subscription, which ends with the last of them', async () => {
  const { host, familiar, watch, print, subscriptions } = await setup()
  const first = watch(printer)
  await expect.poll(() => first.heard).toEqual([{ status: 'printing' }])

  const { monitor } = await familiar.monitors.create({
    room: host.dm().id,
    people: ['aidan'],
    signals: {
      status: { connection: 'home', resource: STATUS, path: 'status' },
    },
    trigger: { kind: 'state', when: { signal: 'status', is: 'error' } },
    notice: { title: 'Printer failed', text: 'It stopped.' },
    proactivity: 'quiet',
  })
  // One who comes later hears the current value at once.
  const second = watch(printer)
  await expect.poll(() => second.heard).toEqual([{ status: 'printing' }])

  await print('error')
  await expect.poll(() => first.heard.at(-1)).toEqual({ status: 'error' })
  expect(second.heard.at(-1)).toEqual({ status: 'error' })
  await expect
    .poll(async () => (await familiar.monitors.list())[0]?.state?.status)
    .toBe('firing')

  first.stop()
  second.stop()
  expect(subscriptions).toEqual(['on'])
  await familiar.monitors.remove(monitor.id)
  await expect.poll(() => subscriptions).toEqual(['on', 'off'])
})

test('a lost connection and lost access are problems, and values return after both', async () => {
  const { workspace, familiar, watch, print } = await setup()
  const { heard } = watch(printer)
  await expect.poll(() => heard).toHaveLength(1)

  await workspace.mcp.reconnect('home')
  await expect
    .poll(() => heard.slice(1))
    .toEqual([{ problem: 'home is disconnected.' }, { status: 'printing' }])

  await familiar.setCapabilities({ mcp: [] })
  const refused = { problem: "This Familiar doesn't use home." }
  await expect.poll(() => heard.at(-1)).toEqual(refused)
  await print('done')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(heard.at(-1)).toEqual(refused)

  await familiar.setCapabilities({ mcp: ['home'] })
  await expect.poll(() => heard.at(-1)).toEqual({ status: 'done' })
})

test('a read-only tool is polled once for everyone, and read at once after a tool that may change it', async () => {
  const { host, workspace, familiar, watch, calls, breakTools } = await setup()
  const slow = watch(shopping)
  await expect.poll(() => slow.heard).toEqual([['Milk']])
  const again = watch(shopping)
  await expect.poll(() => again.heard).toEqual([['Milk']])
  expect(calls).toEqual(['list'])

  // The default wait is far longer than this test's.
  await workspace.tools.run({
    room: host.dm().id,
    familiar: familiar.id,
    author: { id: 'aidan', name: 'Aidan' },
    tool: 'mcp__home__add',
    args: { name: 'Eggs' },
    requestId: 'eggs',
  })
  await expect.poll(() => slow.heard.at(-1)).toEqual(['Milk', 'Eggs'])
  expect(calls).toEqual(['list', 'add', 'list'])

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  onTestFinished(() => void vi.useRealTimers())
  const settle = () => vi.advanceTimersByTimeAsync(0)
  // The most frequent watcher sets the pace, and no faster than allowed.
  const fast = watch({ ...shopping, every: 1 } as LiveSource)
  await vi.waitFor(() => expect(fast.heard).toHaveLength(1))
  breakTools(true)
  await vi.advanceTimersByTimeAsync(2_100)
  await vi.waitFor(() =>
    expect(fast.heard.at(-1)).toEqual({ problem: '["Milk","Eggs"]' }),
  )
  breakTools(false)
  await vi.advanceTimersByTimeAsync(2_100)
  await vi.waitFor(() => expect(fast.heard.at(-1)).toEqual(['Milk', 'Eggs']))
  // Unchanged, it's read but not told of.
  const { length } = calls
  await vi.advanceTimersByTimeAsync(2_100)
  await vi.waitFor(() => expect(calls.length).toBeGreaterThan(length))
  expect(fast.heard).toHaveLength(3)

  for (const { stop } of [slow, again, fast]) {
    stop()
  }
  await settle()
  const stopped = calls.length
  await vi.advanceTimersByTimeAsync(60_000)
  expect(calls).toHaveLength(stopped)
})

test('only what may be read is: no asking tool, no other room, no webhook switched off', async () => {
  const { workspace, familiar, watch, calls } = await setup()
  const unread = watch({ tool: 'mcp__home__add', args: {} })
  await expect
    .poll(() => unread.heard)
    .toEqual([{ problem: "This tool can't be read now." }])
  const elsewhere = watch(shopping, 999 as never)
  await expect
    .poll(() => elsewhere.heard)
    .toEqual([{ problem: "This Familiar isn't in the room." }])
  expect(calls).toEqual([])

  const { webhooks, receive } = workspace.monitors
  const { id, token } = await webhooks.add({ name: 'Tank' })
  const { heard } = watch({ webhook: id })
  const about = watch({ webhook: id, subject: 'attic' })
  const off = { problem: "This Familiar can't read this webhook." }
  await expect.poll(() => heard).toEqual([off])
  await webhooks.use(id, familiar.id, true)
  await expect
    .poll(() => heard.at(-1))
    .toEqual({ problem: 'Nothing has been sent yet.' })
  await receive(token, { kind: 'value', value: 40 })
  await receive(token, { kind: 'event', subject: 'attic', value: 9 })
  await expect.poll(() => heard.at(-1)).toBe(40)
  await expect.poll(() => about.heard.at(-1)).toBe(9)
  expect(heard.at(-1)).toBe(40)
  await webhooks.remove(id)
  await expect.poll(() => heard.at(-1)).toEqual(off)
})

test('the live stream sends each source by its place, stops watching when the client leaves, and refuses a malformed list', async () => {
  const { host, workspace, familiar, print, subscriptions } = await setup()
  const app = createHttpApi(workspace, {
    authenticate: () => ({ id: 'aidan', name: 'Aidan' }),
    allow: () => true,
  })
  const post = (body: unknown, room: number = host.dm().id) =>
    app.request(`/rooms/${room}/live/events`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  const of = (source: unknown) => ({ familiar: familiar.id, source })

  for (const sources of [
    undefined,
    [],
    [of({})],
    [{ source: printer }],
    [of({ tool: 'x' })],
    [of({ ...shopping, every: 'often' })],
    Array.from({ length: 101 }, () => of(printer)),
  ]) {
    expect((await post({ sources })).status).toBe(400)
  }
  expect((await post({ sources: [of(printer)] }, 999)).status).toBe(404)

  const response = await post({ sources: [of(shopping), of(printer)] })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  const live = async (count: number) => {
    const found = () =>
      [...text.matchAll(/event: live\ndata: (.*)\n/g)].map(
        ([, data]) =>
          JSON.parse(data!) as { source: number; update: LiveUpdate },
      )
    while (found().length < count) {
      text += (await reader.read()).value
    }
    return found()
  }
  const at = expect.any(Number)
  expect((await live(2)).toSorted((a, b) => a.source - b.source)).toEqual([
    { source: 0, update: { value: ['Milk'], at } },
    { source: 1, update: { value: { status: 'printing' }, at } },
  ])
  await print('done')
  expect((await live(3)).at(-1)).toEqual({
    source: 1,
    update: { value: { status: 'done' }, at },
  })
  await reader.cancel()
  await expect.poll(() => subscriptions).toEqual(['on', 'off'])
})

test("a plugin's tool sees what its Familiar can follow, and reads it by the same rules", async () => {
  const seen: unknown[] = []
  const look = defineTool({
    name: 'look',
    description: 'Looks at everything live.',
    parameters: schema.obj({}),
    execute: async (_args, _api, context) => {
      const { live } = familiar(context)
      const offered = await live.offered()
      seen.push(offered)
      for (const source of [
        shopping,
        printer,
        { webhook: offered.webhooks[0]!.id, subject: 'attic' },
        { tool: 'mcp__home__add', args: {} },
        { webhook: 'other' },
      ]) {
        seen.push(await live.read(source))
      }
      return { output: [{ type: 'text', text: 'Seen.' }] }
    },
  })
  const {
    host,
    familiar: own,
    calls,
  } = await setup([
    definePlugin({ name: 'look', title: 'Look', tools: [look] }),
  ])
  await own.setCapabilities({ mcp: ['home'], plugins: ['look'] })
  const { id, send } = await homeWebhook(host, own.id)
  await send(9, { subject: 'attic' })
  await host.workspace().monitors.webhooks.add({ name: 'Off' })

  host.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('look', {}), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Done.'),
  ])
  await host.say('Look')

  const at = expect.any(Number)
  expect(seen).toEqual([
    {
      resources: [{ connection: 'home', uri: STATUS, name: 'Printer' }],
      webhooks: [
        { id, name: 'Home', values: [{ subject: 'attic', value: 9, at }] },
      ],
    },
    { value: ['Milk'], at },
    { value: { status: 'printing' }, at },
    { value: 9, at },
    { problem: "This tool can't be read now." },
    { problem: "This Familiar can't read this webhook." },
  ])
  expect(calls).toEqual(['list'])
})
