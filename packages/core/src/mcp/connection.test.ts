import { createRegistry } from '@earendil-works/pi-durable'
import type { Tool } from '@modelcontextprotocol/client'
import {
  Server,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'
import { expect, onTestFinished, test } from 'vitest'
import type { PluginFetch } from '../connections/index.ts'
import { mcpExtension, openConnection } from './connection.ts'
import { AUTO_CODE_TOKENS } from './servers.ts'
import type { ResourceRead } from './subscriptions.ts'

const tool = (name: string, description = `Does ${name}.`): Tool => ({
  name,
  description,
  inputSchema: { type: 'object' },
})
const call = () => Promise.reject(new Error('Not called here.'))
const install = (
  tools: Tool[],
  choices: Parameters<typeof mcpExtension>[2],
  instructions?: string,
) => mcpExtension('linear', tools, choices, call, instructions)

test('eager offers plain tools; code keeps them for scripts under a namespace; turned-off tools are left out', () => {
  const tools = [tool('save_issue'), tool('list_issues'), tool('delete_issue')]
  const settings = { delete_issue: { enabled: false } }

  const eager = install(tools, { mode: 'eager', settings })
  expect(eager.effectiveMode).toBe('eager')
  expect(eager.extension.namespace).toBeUndefined()
  expect(eager.extension.tools?.map((t) => [t.name, t.callers])).toEqual([
    ['mcp__linear__save_issue', undefined],
    ['mcp__linear__list_issues', undefined],
  ])

  const code = install(
    tools,
    { mode: 'code', settings },
    'Linear: issues and projects.\nUse list_issues first.',
  )
  expect(code.extension.namespace).toEqual({
    name: 'linear',
    description:
      'Linear: issues and projects. Tools tools.mcp__linear__<name>: save_issue, list_issues',
    instructions: 'Linear: issues and projects.\nUse list_issues first.',
  })
  expect(code.extension.tools?.map((t) => [t.name, t.callers])).toEqual([
    ['mcp__linear__save_issue', ['tools']],
    ['mcp__linear__list_issues', ['tools']],
  ])
  expect(code.extension.tools?.some((t) => t.deferred)).toBe(false)
  // Weight counts only what would be offered.
  expect(code.weight).toBe(eager.weight)
})

test('with no mode chosen, a server heavier than AUTO_CODE_TOKENS is in code mode', () => {
  const light = install([tool('get_weather')], { settings: {} })
  expect(light.effectiveMode).toBe('eager')
  expect(light.extension.namespace).toBeUndefined()

  const big = [tool('save_issue', 'x'.repeat(AUTO_CODE_TOKENS * 4))]
  const heavy = install(big, { settings: {} })
  expect(heavy.weight).toBeGreaterThan(AUTO_CODE_TOKENS)
  expect(heavy.effectiveMode).toBe('code')
  // The owner's choice wins over weight.
  expect(install(big, { mode: 'eager', settings: {} }).effectiveMode).toBe(
    'eager',
  )
})

/**
 * A connection, listened to only while watched, to an older HTTP server with
 * one resource, which sends changes on each session's own stream.
 */
function whileWatched({ declines = false } = {}) {
  let value = 'first'
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>()
  /** Every stream of changes open now, by its session. */
  const streams = new Map<string, AbortController>()
  const fetch: PluginFetch = async (input, init) => {
    const request = new Request(input, init)
    const id = request.headers.get('mcp-session-id') ?? ''
    if (request.method === 'GET' && declines) {
      return new Response(null, { status: 405 })
    }
    let transport = sessions.get(id)
    if (!transport) {
      const server = new Server(
        { name: 'test', version: '1.0.0' },
        { capabilities: { tools: {}, resources: { subscribe: true } } },
      )
      server.setRequestHandler('tools/list', () => ({ tools: [] }))
      server.setRequestHandler('resources/list', () => ({
        resources: [{ uri: 'test://value', name: 'Value' }],
      }))
      server.setRequestHandler('resources/read', ({ params }) => ({
        contents: [{ uri: params.uri, text: value }],
      }))
      server.setRequestHandler('resources/subscribe', () => ({}))
      server.setRequestHandler('resources/unsubscribe', () => ({}))
      const made = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => void sessions.set(id, made),
        onsessionclosed: (id) => void sessions.delete(id),
      })
      await server.connect(made)
      transport = made
    }
    const response = await transport.handleRequest(request)
    if (request.method !== 'GET') {
      return response
    }
    const drop = new AbortController()
    streams.set(id, drop)
    const signal = AbortSignal.any([drop.signal, request.signal])
    signal.addEventListener('abort', () => streams.delete(id))
    return new Response(
      response.body!.pipeThrough(new TransformStream(), { signal }),
      response,
    )
  }

  const wanted = new Set<string>()
  const heard: ResourceRead[] = []
  const connection = openConnection(
    {
      name: 'test',
      transport: {
        type: 'http',
        url: 'http://test.local/mcp',
        listenForUpdates: true,
        auth: { type: 'none' },
      },
    },
    { settings: {} },
    createRegistry(),
    {
      fetch,
      listening: 'while-watched',
      resources: {
        wanted: () => new Set(wanted),
        deliver: (_uri, read) => heard.push(read),
      },
      expired: () => {},
    },
  )
  onTestFinished(connection.close)
  return {
    connection,
    heard,
    sessions,
    streams,
    set: (next: string) => {
      value = next
    },
    watch: (on: boolean) => {
      if (on) {
        wanted.add('test://value')
      } else {
        wanted.clear()
      }
      connection.resubscribe()
    },
    connected: () =>
      expect
        .poll(() => connection.info().status)
        .toEqual({ type: 'connected' }),
  }
}

test('listened to only while watched, an older server still lists and reads its resources meanwhile, and a dropped stream is caught up on', async () => {
  const { connection, connected, heard, sessions, streams, set, watch } =
    whileWatched()
  await connected()
  const read = () => connection.readResource('test://value')
  expect(await connection.listResources()).toEqual([
    { uri: 'test://value', name: 'Value' },
  ])
  expect(await read()).toEqual({ outcome: 'read', text: 'first' })
  expect(connection.info().pushesUpdates).toBe(true)
  expect(streams.size).toBe(0)
  expect(sessions.size).toBe(1)

  watch(true)
  await expect.poll(() => heard).toEqual([{ outcome: 'read', text: 'first' }])
  expect(streams.size).toBe(1)

  // A change while the stream is down isn't missed.
  set('second')
  streams.values().next().value!.abort()
  await expect
    .poll(() => heard.slice(1))
    .toEqual([
      { outcome: 'failed', message: 'The server ended the subscription.' },
      { outcome: 'read', text: 'second' },
    ])
  expect(streams.size).toBe(1)

  watch(false)
  await expect.poll(() => [streams.size, sessions.size]).toEqual([0, 1])
  expect(await read()).toEqual({ outcome: 'read', text: 'second' })

  // Watched again at once, and closed while it's still opening.
  watch(true)
  await connection.close()
  await expect.poll(() => [streams.size, sessions.size]).toEqual([0, 0])
})

test('an older server that refuses its stream says so, holds nothing open and is still read', async () => {
  const { connection, connected, heard, sessions, watch } = whileWatched({
    declines: true,
  })
  await connected()
  watch(true)
  await expect
    .poll(() => heard)
    .toEqual([
      {
        outcome: 'failed',
        message: "test isn't providing live resource updates.",
      },
    ])
  await expect.poll(() => sessions.size).toBe(1)
  expect(await connection.readResource('test://value')).toEqual({
    outcome: 'read',
    text: 'first',
  })
})
