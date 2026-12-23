import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { expect, test, vi } from 'vitest'
import { schema, type FamiliarPlugin, type RoomApi } from '../index.ts'
import {
  ReopenableStorage,
  replyTo,
  testHost,
  type TestHostOptions,
} from '../testing.ts'
import { defineTool, familiar } from '../tools.ts'

// The gate before a connection's tools: what asks, what doesn't, and that
// a question lives exactly as long as its call, through any restart.

const call = (name: string) =>
  fauxAssistantMessage(fauxToolCall(name, { what: 'it' }), {
    stopReason: 'toolUse',
  })

function plugin(ran: string[]): FamiliarPlugin {
  const tool = (name: string, annotations?: object) =>
    defineTool({
      name,
      description: name,
      parameters: schema.obj({ what: schema.str() }),
      ...(annotations && { annotations }),
      execute: async () => {
        ran.push(name)
        return { output: [{ type: 'text' as const, text: `${name} done` }] }
      },
    })
  return {
    name: 'house',
    title: 'House',
    tools: [
      tool('unlock', { destructiveHint: true }),
      tool('search'),
      tool('light', { destructiveHint: false }),
    ],
  }
}

/** The questions a room's turns show, once there are some. */
async function asked(room: RoomApi) {
  const watch = await room.watchTurns()
  watch.start(async () => {})
  try {
    const questions = () =>
      Object.values(watch.value).flatMap((turn) =>
        'questions' in turn ? (turn.questions ?? []) : [],
      )
    await vi.waitFor(() => expect(questions()).not.toEqual([]))
    return questions()
  } finally {
    await watch.stop()
  }
}

const textOf = (value: unknown) =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'bigint' ? String(part) : part,
  )

async function setup(options: TestHostOptions = {}) {
  const ran: string[] = []
  const notified: string[] = []
  const host = await testHost({
    plugins: [plugin(ran)],
    notify: async ({ title }) => void notified.push(title),
    ...options,
  })
  return { ...host, ran, notified }
}

const resultOf = async (
  host: Awaited<ReturnType<typeof setup>>,
  entry: number,
) => JSON.stringify(await replyTo(host.dm(), entry as never))

test('a destructive tool waits for approval; approving runs it once', async () => {
  const host = await setup()
  host.faux.setResponses([call('unlock'), fauxAssistantMessage('Unlocked')])
  const entry = await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Unlock it',
    requestId: 'unlock',
  })
  const [question] = await asked(host.dm())
  expect(question).toMatchObject({
    kind: 'tool',
    tool: 'unlock',
    arguments: { what: 'it' },
  })
  expect(host.ran).toEqual([])
  expect(host.notified).toEqual(['Familiar needs your OK'])

  await host
    .workspace()
    .questions.answer(question!.familiar, question!.id, { action: 'accept' })
  await resultOf(host, entry)
  expect(host.ran).toEqual(['unlock'])
  await expect(
    host
      .workspace()
      .questions.answer(question!.familiar, question!.id, { action: 'accept' }),
  ).rejects.toThrow('no longer waiting')
})

test('calls one script makes at once each ask, and each answer decides only its own', async () => {
  const host = await setup()
  await host
    .workspace()
    .connections.updateToolSettings(
      { kind: 'plugin', name: 'house' },
      'light',
      {
        askBeforeRunning: true,
      },
    )
  const script =
    "return (await Promise.allSettled([tools.unlock({ what: 'door' }), tools.light({ what: 'hall' })])).map(({ status }) => status).join()"
  const results: string[] = []
  host.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('codemode', { code: script }), {
      stopReason: 'toolUse',
    }),
    (context) => {
      results.push(JSON.stringify(context.messages.at(-1)))
      return fauxAssistantMessage('Done')
    },
  ])
  const entry = await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Both',
    requestId: 'both',
  })
  const questions = await vi.waitFor(async () => {
    const waiting = await asked(host.dm())
    expect(waiting).toHaveLength(2)
    return waiting
  })
  for (const { familiar, id, ...question } of questions) {
    await host.workspace().questions.answer(familiar, id, {
      action:
        'tool' in question && question.tool === 'light' ? 'accept' : 'decline',
    })
  }
  await resultOf(host, entry)
  expect(host.ran).toEqual(['light'])
  expect(results[0]).toContain('rejected,fulfilled')
})

test('declining tells the model; non-destructive and unannotated tools run by default', async () => {
  const host = await setup()
  const results: string[] = []
  host.faux.setResponses([
    call('unlock'),
    (context) => {
      results.push(JSON.stringify(context.messages.at(-1)))
      return call('light')
    },
    call('search'),
    fauxAssistantMessage('Done'),
  ])
  const entry = await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Go',
    requestId: 'go',
  })
  const [question] = await asked(host.dm())
  await host
    .workspace()
    .questions.answer(question!.familiar, question!.id, { action: 'decline' })
  await resultOf(host, entry)
  expect(results[0]).toContain('The person declined this call.')
  expect(host.ran).toEqual(['light', 'search'])
})

test("the owner's policy wins: denied tools never run or ask", async () => {
  const host = await setup()
  const house = { kind: 'plugin' as const, name: 'house' }
  await host
    .workspace()
    .connections.updateToolSettings(house, 'unlock', { enabled: false })
  const [info] = await host.workspace().connections.list()
  expect(
    info!.tools.map(({ name, enabled, askBeforeRunning }) => [
      name,
      enabled,
      askBeforeRunning,
    ]),
  ).toEqual([
    ['unlock', false, true],
    ['search', true, false],
    ['light', true, false],
  ])
  const results: string[] = []
  host.faux.setResponses([
    call('unlock'),
    (context) => {
      results.push(JSON.stringify(context.messages.at(-1)))
      return fauxAssistantMessage('Off')
    },
  ])
  await host.say('Unlock it')
  expect(results[0]).toContain('turned unlock off')
  expect(host.ran).toEqual([])
  expect(host.notified).toEqual([])
})

const unlock = {
  author: { id: 'aidan', name: 'aidan' },
  text: 'Unlock it',
  requestId: 'unlock',
}

test('a waiting question keeps nothing running, and restarts neither replace nor repeat it', async () => {
  let wake: { active: boolean } | undefined
  const host = await setup({ onWake: (now) => (wake = now) })
  host.faux.setResponses([call('unlock')])
  const entry = await host.dm().post(unlock)
  const [first] = await asked(host.dm())
  await vi.waitFor(() => expect(wake?.active).toBe(false))

  for (let restart = 0; restart < 2; restart++) {
    const { dm } = await host.reopen()
    expect(await asked(dm)).toEqual([first])
    await vi.waitFor(() => expect(wake?.active).toBe(false))
  }
  expect(host.notified).toEqual(['Familiar needs your OK'])

  host.faux.setResponses([fauxAssistantMessage('Unlocked')])
  await host
    .workspace()
    .questions.answer(first!.familiar, first!.id, { action: 'accept' })
  await resultOf(host, entry)
  expect(host.ran).toEqual(['unlock'])
})

test('an answer stored just before a crash still decides its call', async () => {
  let answered = false
  let crashed = false
  class CrashingStorage extends ReopenableStorage {
    override async commit(...args: Parameters<ReopenableStorage['commit']>) {
      if (answered && !crashed) {
        crashed = true
        throw new Error('Crashed')
      }
      answered ||= textOf(args[0]).includes('"answer":{"action":"accept"}')
      return super.commit(...args)
    }
  }
  const host = await setup({ storage: new CrashingStorage() })
  host.faux.setResponses([call('unlock')])
  const entry = await host.dm().post(unlock)
  const [question] = await asked(host.dm())
  await host
    .workspace()
    .questions.answer(question!.familiar, question!.id, { action: 'accept' })
  await vi.waitFor(() => expect(crashed).toBe(true))
  expect(host.ran).toEqual([])

  host.faux.setResponses([fauxAssistantMessage('Unlocked')])
  await host.reopen()
  await resultOf(host, entry)
  expect(host.ran).toEqual(['unlock'])
  expect(host.notified).toEqual(['Familiar needs your OK'])
})

test('stopping the turn withdraws its question', async () => {
  const host = await setup()
  host.faux.setResponses([call('unlock')])
  await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Unlock it',
    requestId: 'unlock',
  })
  const [question] = await asked(host.dm())
  await host.dm().stop()
  await vi.waitFor(() =>
    expect(
      host.workspace().questions.answer(question!.familiar, question!.id, {
        action: 'accept',
      }),
    ).rejects.toThrow('no longer waiting'),
  )
  expect(host.ran).toEqual([])
})

test('a new message instead of an answer declines the question, and the Familiar reads it', async () => {
  const host = await setup()
  const seen: string[] = []
  host.faux.setResponses([
    call('unlock'),
    (context) => {
      seen.push(JSON.stringify(context.messages.at(-1)))
      return fauxAssistantMessage('Left it locked.')
    },
    fauxAssistantMessage('Sure, what instead?'),
  ])
  const author = { id: 'aidan', name: 'aidan' }
  const first = await host
    .dm()
    .post({ author, text: 'Unlock it', requestId: 'unlock' })
  await asked(host.dm())
  const second = await host
    .dm()
    .post({ author, text: 'Actually, never mind', requestId: 'never' })
  await resultOf(host, first)
  expect(seen[0]).toContain('sent a new message instead of answering')
  expect(await resultOf(host, second)).toContain('Sure, what instead?')
  expect(host.ran).toEqual([])
})

test('disabling a tool preserves its approval setting when re-enabled', async () => {
  const host = await setup()
  const connections = host.workspace().connections
  const house = { kind: 'plugin' as const, name: 'house' }
  await connections.updateToolSettings(house, 'search', {
    askBeforeRunning: true,
  })
  await connections.updateToolSettings(house, 'search', { enabled: false })

  host.faux.setResponses([call('search'), fauxAssistantMessage('Done')])
  await host.say('Search')
  expect(host.ran).toEqual([])
  expect(host.notified).toEqual([])
  expect((await connections.list())[0]!.tools).toContainEqual(
    expect.objectContaining({
      name: 'search',
      enabled: false,
      askBeforeRunning: true,
    }),
  )

  await connections.updateToolSettings(house, 'search', { enabled: true })
  host.faux.setResponses([call('search'), fauxAssistantMessage('Done')])
  const entry = await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Search again',
    requestId: 'search-again',
  })
  const [question] = await asked(host.dm())
  await host.workspace().questions.answer(question!.familiar, question!.id, {
    action: 'accept',
  })
  await resultOf(host, entry)
  expect(host.ran).toEqual(['search'])
})

test("a private question's values go to the asking tool and are never stored", async () => {
  const key = 'dummy-api-key'
  const written: string[] = []
  class WatchedStorage extends ReopenableStorage {
    override commit(...args: Parameters<ReopenableStorage['commit']>) {
      written.push(textOf(args[0]))
      return super.commit(...args)
    }
  }
  let received: unknown
  const host = await testHost({
    storage: new WatchedStorage(),
    plugins: [
      {
        name: 'weather',
        title: 'Weather',
        tools: [
          defineTool({
            name: 'connect',
            description: 'connect',
            parameters: schema.obj({ what: schema.str() }),
            execute: async (_args, _api, context) => {
              received = await familiar(context).askPrivately({
                message: 'Your API key',
                form: [
                  { name: 'key', title: 'Key', type: 'string', required: true },
                ],
              })
              return { output: [{ type: 'text' as const, text: 'Connected' }] }
            },
          }),
        ],
      },
    ],
  })
  host.faux.setResponses([call('connect'), fauxAssistantMessage('Done')])
  const entry = await host.dm().post({
    author: { id: 'aidan', name: 'aidan' },
    text: 'Connect',
    requestId: 'connect',
  })
  const [question] = await asked(host.dm())
  expect(question).toMatchObject({ kind: 'private', plugin: 'Weather' })
  const { questions } = host.workspace()
  const accept = { action: 'accept', content: { key } } as const
  await questions.answer(question!.familiar, question!.id, accept)
  await expect(
    questions.answer(question!.familiar, question!.id, accept),
  ).rejects.toThrow('no longer waiting')
  await replyTo(host.dm(), entry)
  expect(received).toEqual({ action: 'accept', values: { key } })
  expect(written.join('')).not.toContain(key)
})
