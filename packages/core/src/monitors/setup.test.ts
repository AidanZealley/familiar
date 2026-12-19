import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test, vi } from 'vitest'
import { scriptedModels } from '../models/scripted.ts'
import type { NoticeData, WatchingData } from '../rooms/log.ts'
import {
  fakeClock,
  homeWebhook,
  testHost,
  TEST_ZONE,
  timeAt,
} from '../testing.ts'

const said = (context: TranscriptContext) => JSON.stringify(context.messages)

/** The tools a request offers, by name. */
const offered = ({ messages }: TranscriptContext) =>
  messages.flatMap((message) =>
    message.role === 'system'
      ? (message.toolsAdded ?? []).map(({ name }) => name)
      : [],
  )

/** A home whose tools act or look: only its webhook can be watched. */
function home() {
  const calls: string[] = []
  const server = new Server(
    { name: 'home', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'drain',
        inputSchema: { type: 'object' as const },
        annotations: { destructiveHint: true },
      },
      { name: 'fan', inputSchema: { type: 'object' as const } },
      // Both fail: the vent after it may have opened, the level always.
      { name: 'vent', inputSchema: { type: 'object' as const } },
      {
        name: 'level',
        inputSchema: { type: 'object' as const },
        annotations: { readOnlyHint: true },
      },
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    calls.push(params.name)
    if (params.name === 'vent' || params.name === 'level') {
      return { content: [{ type: 'text', text: 'Timed out.' }], isError: true }
    }
    return { content: [{ type: 'text', text: 'Done.' }] }
  })
  const transport = () => {
    const [client, end] = InMemoryTransport.createLinkedPair()
    void server.connect(end)
    return client
  }
  return { calls, transport }
}

/** Watches `webhook`'s tank. */
const watchTank = (webhook: string) => ({
  title: 'Dehumidifier tank',
  text: 'The tank is full.',
  actions: [{ label: 'Empty tank', tool: 'mcp__home__drain', args: {} }],
  signals: { tank: { webhook, path: 'full' } },
  trigger: { kind: 'state', when: { signal: 'tank', is: true } },
  proactivity: 'notify',
})

/** A second watch in the same answer, on another value. */
const watchLevel = (webhook: string) => ({
  ...watchTank(webhook),
  title: 'Dehumidifier level',
  signals: { level: { webhook, path: 'level' } },
  trigger: { kind: 'state', when: { signal: 'level', above: 90 } },
})

test('once the chat goes quiet, a candidate becomes a monitor, said in one line, through a set-up step that can only read and stays out of the chat, and a stopped one never comes back', async () => {
  const clock = fakeClock(timeAt('2026-03-06 08:30'))
  const { calls, transport } = home()
  const candidates: string[] = []
  const setupTools: string[][] = []
  let about = 'the dehumidifier tank'
  let tankWebhook = ''
  /**
   * What the next step does: watch the tank and its level in one answer,
   * the tank alone, or read a level that fails.
   */
  let plan: 'both' | 'tank' | 'read' = 'both'
  // Which message the call names: the one about the tank, by its number.
  const numberOf = (input: string, words: string) =>
    Number(new RegExp(`(\\d+)\\. [^"]*${words}`).exec(input)?.[1])
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
    maxProactiveCalls: 4,
    models: scriptedModels((request) => {
      const input = said(request.context)
      if (input.includes('You look out for')) {
        candidates.push(input)
        return fauxAssistantMessage(`${numberOf(input, 'full')}: ${about}`)
      }
      if (input.includes('You set up a monitor')) {
        if (request.type === 'tool-result') {
          return fauxAssistantMessage('Nothing to watch.')
        }
        setupTools.push(offered(request.context))
        if (plan === 'read') {
          return fauxAssistantMessage(
            [fauxToolCall('read', { tool: 'mcp__home__level', args: {} })],
            { stopReason: 'toolUse' },
          )
        }
        // Tries to drain through read, then watches the tank twice in
        // one answer: Pi runs the whole round.
        return fauxAssistantMessage(
          [
            fauxToolCall('read', { tool: 'mcp__home__drain' }),
            fauxToolCall('watch', watchTank(tankWebhook)),
            ...(plan === 'both'
              ? [fauxToolCall('watch', watchLevel(tankWebhook))]
              : []),
          ],
          { stopReason: 'toolUse' },
        )
      }
      // Asked to, the chat turns the fan on, or tries the vent, which
      // fails: either message acted.
      if (request.type === 'message' && request.text.includes('fan')) {
        return fauxAssistantMessage([fauxToolCall('mcp__home__fan', {})], {
          stopReason: 'toolUse',
        })
      }
      if (request.type === 'message' && request.text.includes('vent')) {
        return fauxAssistantMessage([fauxToolCall('mcp__home__vent', {})], {
          stopReason: 'toolUse',
        })
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  await host.workspace().mcp.add({
    name: 'home',
    transport: { type: 'stdio', command: 'home', args: [] },
  })
  await vi.waitFor(async () => {
    const [connection] = await host.workspace().connections.list()
    expect(connection?.kind === 'mcp' && connection.status.type).toBe(
      'connected',
    )
  })
  await host.familiar().setCapabilities({ mcp: ['home'] })
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(host.workspace().wake().active).toBe(false))
  }
  const dm = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items
      .filter(
        ({ kind }) => kind !== 'familiar.message' && kind !== 'familiar.reply',
      )
      .map(({ kind, data }) =>
        kind === 'familiar.notice'
          ? (data as NoticeData).text
          : kind === 'familiar.watching'
            ? `watching ${(data as WatchingData).about}`
            : kind,
      )
  const requests = async (kind: string) =>
    (await host.workspace().usage.requests()).requests.filter(
      (request) => request.kind === kind,
    )

  // Tools alone are nothing to watch, nor is a webhook with no message yet:
  // what's said then is never checked.
  const webhook = await homeWebhook(host, host.familiar().id)
  tankWebhook = webhook.id
  await host.say('The dehumidifier tank was full again.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 09:00'))
  await idle()
  expect(candidates).toEqual([])
  // Already full when watched: no notice for it until it's full again.
  await webhook.send({ full: true, level: 95 })

  // Each message puts the check off until ten quiet minutes after it. A
  // message the chat acted on is left out.
  await host.say('Put the fan on, the tank is full.')
  await idle()
  await host.say('Open the vent, the tank is full.')
  await idle()
  await host.say('The dehumidifier tank was full all night again.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 09:05'))
  await host.say('I never notice until the morning.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 09:12'))
  await idle()
  expect(candidates).toEqual([])
  clock.advanceTo(timeAt('2026-03-06 09:16'))
  await idle()
  expect(candidates).toHaveLength(1)
  expect(candidates[0]).toContain('was full all night again')
  expect(candidates[0]).toContain('I never notice until the morning.')
  expect(candidates[0]).not.toContain('Put the fan on')
  expect(candidates[0]).not.toContain('Open the vent')
  expect(candidates[0]).toContain('Can read: webhooks Home.')

  // Setup can offer a drain button but cannot run the drain itself.
  const [monitor] = await host.familiar().monitors.list()
  expect(monitor).toMatchObject({
    notice: { title: 'Dehumidifier tank' },
    actions: [{ ...watchTank(tankWebhook).actions[0], destructive: true }],
  })
  expect(setupTools[0]).toEqual(['read', 'watch'])
  expect(calls).toContain('fan')
  expect(calls).toContain('vent')
  expect(calls).not.toContain('drain')
  expect(await dm()).toEqual(['watching the dehumidifier tank'])
  // The step is one proactive call, apart from the chat's, however many
  // requests it took: the cap counts calls.
  const step = await requests('proactive')
  expect(new Set(step.map(({ call }) => call)).size).toBe(1)
  expect(await host.workspace().usage.count('proactive', 0)).toBe(1)
  // Its requests are Pi's, in its own conversation: counted once.
  const { lifetime } = await host.workspace().usage.summary(7)
  const all = (await host.workspace().usage.requests({ limit: 100 })).requests
  for (const kind of ['output', 'cacheWrite'] as const) {
    expect(lifetime.spend[kind]).toBe(
      all.reduce((total, request) => total + request[kind], 0),
    )
    expect(lifetime.compaction[kind]).toBe(0)
  }
  expect(lifetime.spend.output).toBeGreaterThan(0)

  // Already full when made, it was seeded as firing and stored: a restart
  // tells of nothing.
  await host.reopen()
  await vi.waitFor(async () => {
    const [connection] = await host.workspace().connections.list()
    expect(connection?.kind === 'mcp' && connection.status.type).toBe(
      'connected',
    )
  })
  await host.workspace().monitors.settled()
  await idle()
  expect(await dm()).not.toContain(watchTank(tankWebhook).text)
  expect((await host.familiar().monitors.list())[0]?.state?.status).toBe(
    'firing',
  )

  // A similar title can reach setup. The same stopped condition still can't be created.
  await host.familiar().monitors.remove(monitor!.id)
  about = 'the dehumidifier tank overnight'
  plan = 'tank'
  await host.say('The tank was full again.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 09:40'))
  await idle()
  expect(candidates).toHaveLength(2)
  expect(candidates[1]).not.toContain('was full all night again')
  expect(candidates[1]).toContain('1. ')
  expect(candidates[1]).toContain(
    'Stopped, never to suggest again: Dehumidifier tank.',
  )
  expect(setupTools).toHaveLength(2)
  expect(await host.familiar().monitors.list()).toEqual([])
  expect(
    (await dm()).filter((kind) => kind.startsWith('watching')),
  ).toHaveLength(1)

  // A step whose read fails, then answers, remembers nothing as looked
  // for: a connection that's down says nothing of the candidate.
  plan = 'read'
  about = 'the humidifier level'
  await host.say('The humidifier tank was full all night too.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 10:05'))
  await idle()
  expect(setupTools).toHaveLength(3)
  expect(calls).toContain('level')
  plan = 'tank'
  await host.say('And the tank was full again.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 10:30'))
  await idle()
  expect(candidates).toHaveLength(4)
  expect(candidates[3]).not.toContain('Looked for before')

  // Four setup attempts spent the allowance. Even the suggestion call now pauses.
  expect(setupTools).toHaveLength(4)
  await host.say('The tank was full again this morning.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 11:00'))
  await idle()
  expect(candidates).toHaveLength(4)
})
