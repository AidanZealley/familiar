import type { Context } from '@earendil-works/chord/context'
import type { ConnectionTool, LiveSource } from '@familiar-ai/core'
import { CARD_GUIDE, SHOW_CARD } from '@familiar-ai/web/cards'
import { expect, test } from 'vitest'
import { cardsPlugin } from './plugin.ts'

const named = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
}
const reads = { readOnlyHint: true }
const tool = (
  name: string,
  more: Partial<ConnectionTool> = {},
): ConnectionTool => ({
  name: `mcp__home__${name}`,
  parameters: { type: 'object', properties: {} },
  askBeforeRunning: false,
  ...more,
})
const tools = [
  tool('turn_on', { parameters: named }),
  tool('list_shopping', { annotations: reads }),
  tool('read_diary', { annotations: reads, askBeforeRunning: true }),
]
const lamp = { name: 'Lamp', state: 'on' }

/** Calls one of the plugin's tools as a Familiar with a small home would. */
async function call(name: string, args: object) {
  const read: LiveSource[] = []
  const services = {
    connectionTools: async () => tools,
    live: {
      offered: async () => ({
        resources: [
          { connection: 'bench', uri: 'bench://print', name: 'Print' },
        ],
        webhooks: [
          {
            id: 'ha',
            name: 'Home Assistant',
            values: [
              { subject: 'light.lamp', value: lamp, at: 1 },
              { subject: 'sensor.attic', value: { state: '9' }, at: 1 },
            ],
          },
        ],
      }),
      read: async (source: LiveSource) => {
        read.push(source)
        return 'webhook' in source
          ? { value: lamp, at: 1 }
          : 'tool' in source
            ? { value: [{ id: 1, name: 'Milk' }], at: 1 }
            : { problem: 'The printer is off.' }
      },
    },
  }
  // What core's familiar(context) finds.
  const context = {
    value: (key: { token: symbol }) =>
      key.token === Symbol.for('familiar.toolServices') ? services : undefined,
  } as unknown as Context
  const result = await cardsPlugin.tools
    .find((tool) => tool.name === name)!
    .execute(args as never, {} as never, context)
  const [part] = result.output as { text: string }[]
  return {
    text: part!.text,
    failed: result.isError === true,
    details: result.details,
    read,
  }
}

const card = (source: object, args: object = { name: 'Lamp' }) => ({
  root: 'lamp',
  data: { lamp: source },
  elements: {
    lamp: {
      type: 'Switch',
      props: { label: { $state: '/data/lamp/name' } },
      on: {
        turnOn: {
          action: 'callTool',
          params: { tool: 'mcp__home__turn_on', args },
        },
      },
      children: [],
    },
  },
})
const webhook = { webhook: 'ha', subject: 'light.lamp' }

test('a card is shown with its spec, and one whose source is down is shown with a note', async () => {
  const spec = card(webhook)
  expect(await call(SHOW_CARD, spec)).toEqual({
    text: 'The card is shown.',
    failed: false,
    details: { spec },
    read: [webhook],
  })

  const down = await call(
    SHOW_CARD,
    card({ connection: 'bench', resource: 'bench://print' }),
  )
  expect(down.failed).toBe(false)
  expect(down.text).toContain('The printer is off.')
})

test('a card is refused, with what to fix, for a source or call its Familiar may not make', async () => {
  for (const source of [
    { tool: 'mcp__home__turn_on', args: { name: 'Lamp' } },
    { tool: 'mcp__home__read_diary' },
    { tool: 'mcp__home__list_shopping', every: 'often' },
    { connection: 'home', resource: 'bench://print' },
    { webhook: 'someone-elses' },
  ]) {
    const { failed, text, details, read } = await call(SHOW_CARD, card(source))
    expect(failed, JSON.stringify(source)).toBe(true)
    expect(text).toContain("The card wasn't shown.")
    expect(details).toBeUndefined()
    expect(read).toEqual([])
  }

  const wrong = await call(SHOW_CARD, card(webhook, {}))
  expect(wrong.failed).toBe(true)
  expect(wrong.text).toContain('"lamp" turnOn calls mcp__home__turn_on')
  // Args the person or the data fills in are only known once it's used.
  const later = card(webhook, { name: { $state: '/data/lamp/name' } })
  expect((await call(SHOW_CARD, later)).failed).toBe(false)

  const gone = card(webhook)
  gone.elements.lamp.on.turnOn.params.tool = 'mcp__home__teleport'
  expect((await call(SHOW_CARD, gone)).text).toContain('mcp__home__teleport')
})

test('the guide names the tools and the sources about what was asked, with their values', async () => {
  const { text } = await call(CARD_GUIDE, { about: 'the lamp' })
  expect(text).toContain('- mcp__home__turn_on(name): ')
  expect(text).toContain('- mcp__home__read_diary() [read-only, asks first]: ')
  expect(text).toContain(
    `- ${JSON.stringify(webhook)} (Home Assistant): ${JSON.stringify(lamp)}`,
  )
  expect(text).not.toContain('sensor.attic')
})
