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

/** A home with a read-only tank sensor and a destructive drain. */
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
    ],
  }))
  server.setRequestHandler('tools/call', ({ params }) => {
    calls.push(params.name)
    return { content: [{ type: 'text', text: '{"full":false}' }] }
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
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
    models: scriptedModels((request) => {
      const input = said(request.context)
      if (input.includes('You look out for')) {
        candidates.push(input)
        return fauxAssistantMessage(
          [fauxToolCall('watch_candidate', { about, quote: 'tank' })],
          { stopReason: 'toolUse' },
        )
      }
      if (input.includes('You are setting up a monitor')) {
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

  // Each message puts the check off until ten quiet minutes after it.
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
  expect(candidates[0]).toContain('Can read: connections home.')

  // Only the announcement shows. The step was never offered the drain,
  // and calling it anyway ran nothing.
  const [monitor] = await familiar.monitors.list()
  expect(monitor).toMatchObject({ notice: { title: 'Dehumidifier tank' } })
  expect(setupTools[0]).toEqual(['mcp__home__tank', 'watch'])
  expect(calls).not.toContain('drain')
  expect(await dm()).toEqual([
    'familiar.message',
    'familiar.reply',
    'familiar.message',
    'familiar.reply',
    "I'll keep an eye on the dehumidifier tank.",
  ])
  // The chat made only its two replies; the step is one proactive call.
  expect(await requests('chat')).toHaveLength(2)
  expect(await requests('proactive')).toHaveLength(1)

  // Stopped: worded differently, the step runs, but its write is refused.
  await familiar.monitors.remove(monitor!.id)
  about = 'the spare room tank'
  await host.say('The tank was full again.')
  await idle()
  clock.advanceTo(timeAt('2026-03-06 09:40'))
  await idle()
  expect(candidates).toHaveLength(2)
  expect(candidates[1]).not.toContain('was full all night again')
  expect(candidates[1]).toContain(
    'Stopped, never to suggest again: Dehumidifier tank.',
  )
  expect(setupTools).toHaveLength(2)
  expect(await familiar.monitors.list()).toEqual([])
  expect((await dm()).filter((kind) => kind.startsWith("I'll"))).toHaveLength(1)
})
