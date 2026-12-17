import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { expect, test, vi } from 'vitest'
import { scriptedModels } from '../../models/scripted.ts'
import { fakeClock, testHost, TEST_ZONE, timeAt } from '../../testing.ts'

/** A home with one read-only sensor: something to watch. */
function home() {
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
    ],
  }))
  server.setRequestHandler('tools/call', () => ({
    content: [{ type: 'text', text: '{"full":false}' }],
  }))
  return () => {
    const [client, end] = InMemoryTransport.createLinkedPair()
    void server.connect(end)
    return client
  }
}

test.each([
  ['nothing', false],
  ['a connection', true],
])(
  "with %s to watch, filing's request is byte for byte the one before monitors",
  async (_, connected) => {
    const clock = fakeClock(timeAt('2026-03-06 09:00'))
    let filing: TranscriptContext | undefined
    const host = await testHost({
      timeZone: TEST_ZONE,
      now: clock.now,
      setTimer: clock.setTimer,
      ...(connected && { mcpStdio: home() }),
      models: scriptedModels((request) => {
        if (request.type === 'memory' && request.call === 'file') {
          filing ??= request.context
          return fauxAssistantMessage([fauxToolCall('file', {})], {
            stopReason: 'toolUse',
          })
        }
        return fauxAssistantMessage('Noted.')
      }),
    })
    if (connected) {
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
      await host.familiar().setCapabilities({ mcp: ['home'] })
    }
    await host.say('The dehumidifier tank was full all night again.')
    clock.advanceTo(timeAt('2026-03-07 04:00'))
    await vi.waitFor(() => expect(filing).toBeDefined())
    // Made on the commit before monitors (c85271a), with nothing connected.
    await expect(JSON.stringify(filing, null, 1)).toMatchFileSnapshot(
      './filing-request.snap',
    )
  },
)
