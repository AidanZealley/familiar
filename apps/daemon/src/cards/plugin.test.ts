import type { Context } from '@earendil-works/chord/context'
import type { ConnectionTool } from '@familiar-ai/core'
import { expect, test } from 'vitest'
import { cardsPlugin } from './plugin.ts'

const showCard = cardsPlugin.tools![0]!

const tools: ConnectionTool[] = [
  {
    name: 'mcp__home__GetLiveContext',
    parameters: { type: 'object', properties: {} },
    askBeforeRunning: false,
  },
  {
    name: 'mcp__home__HassTurnOn',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
    askBeforeRunning: false,
  },
]

// What core's familiar(context) finds: only the services show_card uses.
const context = {
  value: (key: { token: symbol }) =>
    key.token === Symbol.for('familiar.toolServices')
      ? { connectionTools: async () => tools }
      : undefined,
} as unknown as Context

const api = {
  executeTool: async () => {
    throw new Error('show_card must return before any refresh read')
  },
} as never

const card = (tool: string, on: boolean) => ({
  root: 'kitchen',
  state: { on },
  elements: {
    kitchen: {
      type: 'Switch',
      props: { label: 'Kitchen', checked: { $bindState: '/on' } },
      on: {
        turnOn: {
          action: 'callTool',
          params: { tool, args: { name: 'Kitchen' } },
        },
      },
      children: [],
    },
  },
  refresh: {
    tool: 'mcp__home__GetLiveContext',
    extract: {
      '/on': {
        match: "names: Kitchen\\n  state: '(on|off)'",
        map: { on: true, off: false },
      },
    },
  },
})

const show = async (spec: object) => {
  const result = await showCard.execute(spec as never, api, context)
  const [first] = result.output as { text: string }[]
  return { isError: Boolean(result.isError), text: first!.text }
}

test('show_card rejects unknown tools and shows structurally valid cards without reading', async () => {
  const unknown = await show(card('mcp__home__Teleport', false))
  expect(unknown.isError).toBe(true)
  expect(unknown.text).toContain(
    "runs mcp__home__Teleport, which isn't one of your MCP connection tools",
  )

  const offline = card('mcp__home__HassTurnOn', false)
  expect(
    await show({
      ...offline,
      state: { on: null },
      refresh: { ...offline.refresh, onMissing: 'clear' },
    }),
  ).toEqual({ isError: false, text: 'The card is shown.' })

  const invalidRefresh = await show({
    ...offline,
    refresh: { ...offline.refresh, extract: { '/on': { match: '(' } } },
  })
  expect(invalidRefresh.isError).toBe(true)
  expect(invalidRefresh.text).toContain('refresh /on: match')

  expect(await show(card('mcp__home__HassTurnOn', true))).toEqual({
    isError: false,
    text: 'The card is shown.',
  })
})
