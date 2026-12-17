import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test, vi } from 'vitest'
import type { FileArgs } from '../memory/filing/apply.ts'
import { scriptedModels } from '../models/scripted.ts'
import type { NoticeData } from '../rooms/log.ts'
import { fakeClock, testHost, TEST_ZONE, timeAt } from '../testing.ts'

const said = (context: TranscriptContext) => JSON.stringify(context.messages)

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

/** The set-up turn's one script: tries to drain the tank, then watches it. */
const script = `
try { await tools.mcp__home__drain({}) } catch {}
return await tools.monitors__watch({
  title: 'Dehumidifier tank',
  text: 'The tank is full.',
  announce: "I'll keep an eye on the dehumidifier tank.",
  signals: { tank: { tool: 'mcp__home__tank', args: {}, path: 'full' } },
  when: { signal: 'tank', is: true },
  proactivity: 'notify',
})`

test("the candidate call's candidate becomes an announced monitor through a set-up turn that can only read, and a stopped one never comes back", async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  const { calls, transport } = home()
  const candidates: string[] = []
  let about = 'the dehumidifier tank'
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    mcpStdio: transport,
    models: scriptedModels((request) => {
      const input = said(request.context)
      if (input.includes('You keep the memory of')) {
        const args: FileArgs = {}
        return fauxAssistantMessage([fauxToolCall('file', args)], {
          stopReason: 'toolUse',
        })
      }
      if (input.includes('You look out for')) {
        candidates.push(input)
        return fauxAssistantMessage(
          [fauxToolCall('watch_candidate', { about, quote: 'tank' })],
          { stopReason: 'toolUse' },
        )
      }
      const latest = request.context.messages.findLast(
        ({ role }) => role === 'user',
      )
      if (JSON.stringify(latest).includes('[Monitor set-up')) {
        return request.type === 'tool-result'
          ? fauxAssistantMessage('Done.')
          : fauxAssistantMessage([fauxToolCall('codemode', { code: script })], {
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

  await host.say('The dehumidifier tank was full all night again.')
  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await idle()
  expect(candidates[0]).toContain('Can read: connections home.')

  // Only the announcement shows; the drain was refused, not run.
  const [monitor] = await familiar.monitors.list()
  expect(monitor).toMatchObject({ notice: { title: 'Dehumidifier tank' } })
  expect(calls).not.toContain('drain')
  expect(await dm()).toEqual([
    'familiar.message',
    'familiar.reply',
    "I'll keep an eye on the dehumidifier tank.",
  ])
  const proactive = (await workspace.usage.requests()).requests.filter(
    ({ kind }) => kind === 'proactive',
  )
  expect(proactive).toHaveLength(1)

  // Stopped: worded differently, the turn runs, but its write is refused.
  await familiar.monitors.remove(monitor!.id)
  about = 'the spare room tank'
  await host.say('The tank was full again.')
  clock.advanceTo(timeAt('2026-03-08 04:00'))
  await idle()
  expect(candidates[1]).toContain(
    'Stopped, never to suggest again: Dehumidifier tank.',
  )
  expect(await familiar.monitors.list()).toEqual([])
  expect((await dm()).filter((kind) => kind.startsWith("I'll"))).toHaveLength(1)
})
