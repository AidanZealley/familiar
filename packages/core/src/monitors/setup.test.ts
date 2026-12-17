import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test, vi } from 'vitest'
import { scriptedModels } from '../models/scripted.ts'
import type { NoticeData } from '../rooms/log.ts'
import { fakeClock, testHost, TEST_ZONE, timeAt } from '../testing.ts'

const said = (context: TranscriptContext) => JSON.stringify(context.messages)

/** The tools a request offers, by name. */
const offered = ({ messages }: TranscriptContext) =>
  messages.flatMap((message) =>
    message.role === 'system'
      ? (message.toolsAdded ?? []).map(({ name }) => name)
      : [],
  )

/** A home with a read-only tank sensor, a destructive drain and a fan. */
function home() {
  const calls: string[] = []
  const server = new Server(
    { name: 'home', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler('tools/list', () => ({
    tools: [
      {
        name: 'tank',
        inputSchema: { type: 'object' as const },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'drain',
        inputSchema: { type: 'object' as const },
        annotations: { destructiveHint: true },
      },
      { name: 'fan', inputSchema: { type: 'object' as const } },
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    calls.push(params.name)
    // Already full when watched: no notice for it until it's full again.
    return { content: [{ type: 'text', text: '{"full":true}' }] }
  })
  const transport = () => {
    const [client, end] = InMemoryTransport.createLinkedPair()
    void server.connect(end)
    return client
  }
  return { calls, transport }
}

const watchTank = {
  title: 'Dehumidifier tank',
  text: 'The tank is full.',
  announce: "I'll keep an eye on the dehumidifier tank.",
  signals: { tank: { tool: 'mcp__home__tank', args: {}, path: 'full' } },
  when: { signal: 'tank', is: true },
  proactivity: 'notify',
}

test('once the chat goes quiet, a candidate becomes an announced monitor through a set-up step that can only read and stays out of the chat, and a stopped one never comes back', async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  const { calls, transport } = home()
  const candidates: string[] = []
  const setupTools: string[][] = []
  let about = 'the dehumidifier tank'
  // Which message the call names: the one about the tank, by its number.
  const numberOf = (input: string, words: string) =>
    Number(new RegExp(`(\\d+)\\. [^"]*${words}`).exec(input)?.[1])
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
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
        // Tries the drain it wasn't given, then watches the tank.
        return fauxAssistantMessage(
          [
            fauxToolCall('mcp__home__drain', {}),
            fauxToolCall('watch', watchTank),
          ],
          { stopReason: 'toolUse' },
        )
      }
      // Asked to, the chat turns the fan on: that message acted.
      if (request.type === 'message' && request.text.includes('fan')) {
        return fauxAssistantMessage([fauxToolCall('mcp__home__fan', {})], {
          stopReason: 'toolUse',
        })
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  const workspace = host.workspace()
  await workspace.mcp.add({
    name: 'home',
    transport: { type: 'stdio', command: 'home', args: [] },
  })
  await vi.waitFor(async () => {
    const [connection] = await workspace.connections.list()
    expect(connection?.kind === 'mcp' && connection.status.type).toBe(
      'connected',
    )
  })
  const familiar = host.familiar()
  await familiar.setCapabilities({ mcp: ['home'] })
  const idle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(workspace.wake().active).toBe(false))
  }
  const dm = async () =>
    (await host.dm().history({ order: 'ascending' }, 100)).items.map(
      ({ kind, data }) =>
        kind === 'familiar.notice' ? (data as NoticeData).text : kind,
    )
  const requests = async (kind: string) =>
    (await workspace.usage.requests()).requests.filter(
      (request) => request.kind === kind,
    )

  // Each message puts the check off until ten quiet minutes after it. A
  // message the chat acted on is left out.
  await host.say('Put the fan on, the tank is full.')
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
  expect(candidates[0]).toContain('Can read: connections home.')

  // Only the announcement shows. The step was never offered the drain,
  // and calling it anyway ran nothing.
  const [monitor] = await familiar.monitors.list()
  expect(monitor).toMatchObject({ notice: { title: 'Dehumidifier tank' } })
  expect(setupTools[0]).toEqual(['read', 'watch'])
  expect(calls).toContain('fan')
  expect(calls).not.toContain('drain')
  expect(await dm()).toEqual([
    'familiar.message',
    'familiar.reply',
    'familiar.message',
    'familiar.reply',
    'familiar.message',
    'familiar.reply',
    "I'll keep an eye on the dehumidifier tank.",
  ])
  // The step is one proactive call, apart from the chat's, however many
  // requests it took: the cap counts calls.
  const step = await requests('proactive')
  expect(new Set(step.map(({ call }) => call)).size).toBe(1)
  expect(await workspace.usage.count('proactive', 0)).toBe(1)

  // Stopped: worded differently, the step runs, but its write is refused.
  await familiar.monitors.remove(monitor!.id)
  about = 'the spare room tank'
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
  expect(await familiar.monitors.list()).toEqual([])
  expect((await dm()).filter((kind) => kind.startsWith("I'll"))).toHaveLength(1)
})
