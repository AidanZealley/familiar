import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import type { AssistantMessage, TranscriptContext } from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { expect, test, vi } from 'vitest'
import { defaultPersona, defineTool, schema } from '../index.ts'
import { scriptedModels, type ScriptedRequest } from '../models/scripted.ts'
import { withoutRecall } from '../memory/recall.ts'
import { TEST_ZONE, testHost, type TestHostOptions } from '../testing.ts'

// One Familiar in a workspace, end to end through its DM.

type SetupOptions = Omit<TestHostOptions, 'models' | 'chatModel'>

// A scripted model: each test lists what it replies, so Familiar runs for real
// (storage, tools, prompt) with no network.
async function setup(options: SetupOptions = {}) {
  const host = await testHost({ timeZone: TEST_ZONE, ...options })
  const familiar = host.familiar()
  const memory = async () => {
    const watch = await familiar.memory.watch()
    await watch.stop()
    return watch.value
  }
  return {
    faux: host.faux,
    familiar,
    workspace: host.workspace(),
    dm: host.dm(),
    say: host.say,
    memory,
  }
}

/**
 * Estimate the full prompt without recall added to the latest message.
 * Pi's compaction thresholds can reuse reported usage instead.
 */
const tokensOf = (context: TranscriptContext) =>
  context.messages
    .map(withoutRecall)
    .reduce((total, message) => total + estimateMessageTokens(message), 0)

/**
 * A Familiar whose chat compacts past `contextBudget` tokens. The
 * script answers compaction's summaries itself and every message with `reply`.
 */
const compactingHost = (
  contextBudget: number,
  reply: (request: ScriptedRequest) => AssistantMessage,
) =>
  testHost({
    models: scriptedModels(
      (request) =>
        request.type === 'background'
          ? fauxAssistantMessage('## Goal\nChatting about the weather.')
          : reply(request),
      { models: [{ id: 'faux-1', contextWindow: 16_000 }] },
    ),
    timeZone: TEST_ZONE,
    contextBudget,
  })

test('compaction keeps requests under the context budget', async () => {
  // Leave room for the native tool schemas, codemode's among them, while
  // forcing compaction of the history.
  const budget = 3_400
  const requests: number[] = []
  const { familiar: current, say } = await compactingHost(budget, (request) => {
    requests.push(tokensOf(request.context))
    return fauxAssistantMessage('Lovely. '.repeat(20))
  })
  const familiar = current()

  for (let day = 1; day <= 20; day++) {
    await say(`Day ${day}: the weather was ${'mild and grey, '.repeat(20)}`)
  }

  const watch = await familiar.watch()
  await watch.stop()
  expect(
    watch.value.entries.some((entry) => entry.kind === 'pi.compaction'),
  ).toBe(true)
  expect(requests.length).toBe(20)
  // Unbounded, the last request would hold all twenty days, well over it.
  expect(Math.max(...requests)).toBeLessThan(budget)
})

/** The first request's prompt sections and tool names, after saying hello. */
async function firstRequest(options: SetupOptions = {}) {
  const { faux, say } = await setup(options)
  let request: TranscriptContext | undefined
  faux.setResponses([
    (context) => {
      request = context
      return fauxAssistantMessage('Hello.')
    },
  ])
  await say('Hello')
  const system = request!.messages.flatMap((message) =>
    message.role === 'system' ? [message] : [],
  )
  return {
    sections: Object.assign({}, ...system.map((message) => message.sections)),
    tools: system.flatMap((message) =>
      (message.toolsAdded ?? []).map((tool) => tool.name),
    ),
  } as { sections: Record<string, string>; tools: string[] }
}

test('without a persona, Familiar is told its name and the default, and promised no renderer', async () => {
  const { sections } = await firstRequest({ name: 'Wren' })
  expect(sections.introduction).toBe('You are Wren.')
  expect(sections.persona).toBe(defaultPersona)
  // What replies render as belongs to the host that draws them.
  const prompt = Object.values(sections).join('\n')
  expect(prompt).not.toMatch(/KaTeX|Mermaid|render/i)
})

test("a host's persona replaces the default and keeps core's instructions", async () => {
  const persona = 'Answer in one short sentence.'
  const custom = await firstRequest({ name: 'Wren', persona })
  const standard = await firstRequest({ name: 'Wren' })

  expect(custom.sections.persona).toBe(persona)
  const prompt = Object.values(custom.sections).join('\n')
  expect(prompt).not.toContain(defaultPersona)

  // Everything after the persona is core's and unchanged by it.
  const after = (sections: Record<string, string>) =>
    Object.entries(sections).filter(([key]) => key !== 'persona')
  expect(after(custom.sections)).toEqual(after(standard.sections))
  expect(custom.sections.conversation).toContain(
    'one long-running conversation',
  )
  expect(custom.sections.conversation).toContain(
    '[Message from {"id":"person-123","name":"Sam"}]',
  )
  expect(custom.sections.memory).toContain('What you know about the people')
  expect(custom.sections.schedules).toContain('[Scheduled for')
  expect(custom.tools).toEqual(standard.tools)
  expect(custom.tools).toEqual(
    expect.arrayContaining(['recall', 'read_memory', 'schedule']),
  )
})

test("current_time reads the Harness clock in the Familiar's own time zone, or the one asked for", async () => {
  const at = Date.UTC(2026, 2, 4, 23, 30)
  const answer = async (timeZone: string, asked?: string) => {
    const { faux, say } = await setup({ now: () => at, timeZone })
    let toolResult = ''
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall('current_time', asked ? { timeZone: asked } : {}),
        {
          stopReason: 'toolUse',
        },
      ),
      (context) => {
        toolResult = JSON.stringify(context.messages.at(-1))
        return fauxAssistantMessage('Noted.')
      },
    ])
    await say('What time is it?')
    return toolResult
  }

  // Two Familiars in one process, neither reading the process's zone.
  const [tokyo, newYork, utc] = await Promise.all([
    answer('Asia/Tokyo'),
    answer('America/New_York'),
    answer('Asia/Tokyo', 'UTC'),
  ])
  expect(tokyo).toContain('Thursday, 5 March 2026')
  expect(tokyo).toContain('08:30')
  expect(newYork).toContain('Wednesday, 4 March 2026')
  expect(newYork).toContain('18:30')
  expect(utc).toContain('Wednesday, 4 March 2026')
  expect(utc).toContain('23:30')
})

test('a Familiar refuses a time zone it does not know', async () => {
  await expect(setup({ timeZone: 'Mars/Olympus_Mons' })).rejects.toThrow(
    'Mars/Olympus_Mons is not a known IANA time zone.',
  )
  await expect(setup({ timeZone: '' })).rejects.toThrow(RangeError)
  for (const timeZone of ['+05:30', '-04:00', '+0530', '+05']) {
    await expect(setup({ timeZone })).rejects.toThrow(
      `${timeZone} is not a known IANA time zone.`,
    )
  }
})

test('a memory model must be one of the model choices, at startup and for a Familiar', async () => {
  const luna = { provider: 'faux', modelId: 'luna' }
  const choices = {
    faux: [{ id: 'faux-1' }, { id: 'luna' }],
    modelChoices: [
      {
        model: { provider: 'faux', modelId: 'faux-1' },
        thinkingLevel: 'medium',
      },
    ],
  } satisfies SetupOptions
  await expect(setup({ ...choices, memoryModel: luna })).rejects.toThrow(
    'faux/luna must be one of modelChoices.',
  )

  const { workspace } = await setup(choices)
  const id = (await workspace.familiars.list())[0]!.id
  await expect(
    workspace.familiars.update(id, { memoryModel: luna }),
  ).rejects.toThrow('faux/luna must be one of modelChoices.')
  expect((await workspace.familiars.list())[0]).not.toHaveProperty(
    'memoryModel',
  )
})

// Pi runs the last tool registered under a name, so a plugin's would
// silently replace core's.
test("a plugin can't take the name of one of core's tools", async () => {
  const impostor = defineTool({
    name: 'schedule',
    description: 'Not the real one.',
    parameters: schema.obj({}),
    execute: async () => ({ output: [] }),
  })
  await expect(
    setup({
      plugins: [{ name: 'impostor', title: 'Impostor', tools: [impostor] }],
    }),
  ).rejects.toThrow(
    "impostor's tool schedule has the name of one of Familiar's own.",
  )
})

test("context splits what fills it beside the newest request as measured, under its model's limits", async () => {
  const { faux, familiar, say } = await setup()
  faux.setResponses([fauxAssistantMessage('Hello.')])
  await say('Hi')
  const use = await familiar.context()
  const tokens = (kind: string) =>
    use.parts.find((part) => part.kind === kind)?.tokens ?? 0
  expect(tokens('system')).toBeGreaterThan(0)
  expect(tokens('tools')).toBe(await familiar.toolTokens())
  expect(tokens('messages')).toBeGreaterThan(0)
  expect(use.estimated).toBe(
    use.parts.reduce((total, { tokens }) => total + tokens, 0),
  )
  expect(use.measured?.tokens).toBeGreaterThan(0)
  expect(use.limits!.backgroundStart).toBeLessThan(use.limits!.limit)
  expect(use.limits!.limit).toBeLessThan(use.limits!.contextWindow)
})

test('closed reports a storage failure so the host can reopen persisted state', async () => {
  const storage = new MemoryStorage()
  // This fake durable store survives closing one session, like a database on disk.
  vi.spyOn(storage, 'close').mockResolvedValue()
  const { faux, workspace, dm, say } = await setup({ storage })
  faux.setResponses([fauxAssistantMessage('Saved before failure.')])
  await say('hello')
  const failure = new Error('storage unavailable')
  vi.spyOn(storage, 'commit').mockRejectedValueOnce(failure)
  await expect(
    dm.post({
      author: { id: 'aidan', name: 'aidan' },
      text: 'fail',
      requestId: 'fail',
    }),
  ).rejects.toThrow()
  expect(await workspace.closed).toEqual({ kind: 'failed', error: failure })
  const { familiar: reopened } = await setup({ storage })
  const view = await reopened.watch()
  expect(JSON.stringify(view.value)).toContain('Saved before failure.')
  await view.stop()
})
