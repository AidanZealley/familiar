import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import {
  createRegistry,
  type HarnessSettings,
  type ModelRef,
} from '@earendil-works/pi-durable'
import { expect, test } from 'vitest'
import { harnessOptions } from '../workspace/harness.ts'
import { fauxModels, testHost } from '../testing.ts'
import { ModelError, type ModelChoice } from './models.ts'

const sol = { provider: 'faux', modelId: 'sol' }
const luna = { provider: 'faux', modelId: 'luna' }
const both: ModelChoice[] = [
  { model: sol, thinkingLevel: 'low' },
  { model: luna, thinkingLevel: 'medium' },
]

const solAndLuna = [
  { id: 'sol', reasoning: true, contextWindow: 16_000 },
  { id: 'luna', reasoning: true, contextWindow: 64_000 },
  { id: 'terra', reasoning: true, contextWindow: 64_000 },
  { id: 'plain', reasoning: false, contextWindow: 64_000 },
]

// Each reply records the model and level its request was sent with.
async function open(modelChoices = both) {
  const host = await testHost({
    faux: solAndLuna,
    chatModel: sol,
    modelChoices,
  })
  const requests: [string, ModelThinkingLevel | undefined][] = []
  host.faux.setResponses(
    Array.from({ length: 20 }, () => (_context, options, _state, model) => {
      requests.push([model.id, options?.reasoning])
      return fauxAssistantMessage('Hello.')
    }),
  )
  return {
    familiar: host.familiar,
    workspace: host.workspace,
    reopen: host.reopen,
    /** Sends `text` and returns the model and level that answered it. */
    say: async (text: string) => {
      await host.say(text)
      return requests.at(-1)
    },
  }
}

test('each model keeps the level last picked for it', async () => {
  const f = await open()
  const familiar = f.familiar()
  const say = f.say
  await familiar.setModel(luna)
  await familiar.setThinkingLevel('high')
  // Sol was never changed, so it starts on its own default.
  await familiar.setModel(sol)
  expect(await say('one')).toEqual(['sol', 'low'])

  await familiar.setModel(luna)
  expect(await say('two')).toEqual(['luna', 'high'])
})

test('the model and level survive a restart', async () => {
  const f = await open()
  await f.familiar().setModel(luna)
  await f.familiar().setThinkingLevel('high')
  await f.reopen()
  expect(await f.say('hello')).toEqual(['luna', 'high'])
})

test('a model no longer offered falls back to the default', async () => {
  const f = await open()
  await f.familiar().setModel(luna)
  await f.reopen({ modelChoices: [both[0]] })
  expect(await f.say('hello')).toEqual(['sol', 'low'])
})

test('what chose a replaced model moves to its replacement, with its level', async () => {
  const f = await open()
  const { id } = f.familiar()
  await f.workspace().setModelDefaults({
    memory: { ...luna, thinkingLevel: 'high' },
  })
  await f.workspace().familiars.update(id, { memoryModel: luna })
  await f.familiar().setModel(luna)
  await f.familiar().setThinkingLevel('high')

  // Not offered and not replaced, as when a key is removed: kept meanwhile.
  await f.reopen({ modelChoices: [both[0]] })
  expect(await f.say('one')).toEqual(['sol', 'low'])

  const terra = { provider: 'faux', modelId: 'terra' }
  const replaces = ({ modelId }: ModelRef) => modelId === 'luna'
  await f.reopen({
    modelChoices: [both[0], { model: terra, thinkingLevel: 'low', replaces }],
  })
  expect(await f.say('two')).toEqual(['terra', 'high'])
  expect((await f.workspace().modelDefaults()).memory).toEqual({
    ...terra,
    thinkingLevel: 'high',
  })
  expect(await f.workspace().familiars.list()).toMatchObject([
    { chatModel: terra, memoryModel: terra },
  ])

  // It moved, rather than being read as the new model.
  await f.reopen({
    modelChoices: [both[0], { model: terra, thinkingLevel: 'low' }],
  })
  expect(await f.say('three')).toEqual(['terra', 'high'])
})

test('a picked level its replacement does not support is dropped', async () => {
  const f = await open()
  await f.familiar().setModel(luna)
  await f.familiar().setThinkingLevel('high')
  const plain = { provider: 'faux', modelId: 'plain' }
  await f.reopen({
    modelChoices: [
      both[0],
      {
        model: plain,
        thinkingLevel: 'off',
        replaces: ({ modelId }) => modelId === 'luna',
      },
    ],
  })
  expect((await f.familiar().watchModel()).value?.thinkingLevel).toBe('off')
})

test("a chat follows the workspace's default until it chooses its own", async () => {
  const f = await open()
  const workspace = f.workspace()
  const id = f.familiar().id
  await workspace.setModelDefaults({ chat: luna })
  expect(await f.say('one')).toEqual(['luna', 'medium'])

  await f.familiar().setModel(sol)
  await workspace.setModelDefaults({ chat: luna })
  expect(await f.say('two')).toEqual(['sol', 'low'])

  await workspace.familiars.update(id, { chatModel: null })
  expect(await f.say('three')).toEqual(['luna', 'medium'])
  await f.reopen()
  expect(await f.say('four')).toEqual(['luna', 'medium'])
})

test('a default level applies to its model until a Familiar picks its own', async () => {
  const f = await open()
  const workspace = f.workspace()
  await workspace.setModelDefaults({ chat: { ...sol, thinkingLevel: 'high' } })
  expect(await f.say('one')).toEqual(['sol', 'high'])
  // Another model runs at its own level, not the default's.
  await f.familiar().setModel(luna)
  expect(await f.say('two')).toEqual(['luna', 'medium'])

  await f.familiar().setModel(sol)
  await f.familiar().setThinkingLevel('minimal')
  await workspace.setModelDefaults({ chat: { ...sol, thinkingLevel: 'low' } })
  expect(await f.say('three')).toEqual(['sol', 'minimal'])
  await expect(
    workspace.setModelDefaults({ chat: { ...sol, thinkingLevel: 'max' } }),
  ).rejects.toThrow('has no max reasoning')
})

test('models and levels outside the model choices are refused', async () => {
  const familiar = (await open()).familiar()
  await expect(
    familiar.setModel({ provider: 'faux', modelId: 'other' }),
  ).rejects.toThrow(ModelError)
  await expect(familiar.setThinkingLevel('max')).rejects.toThrow(ModelError)
})

test('every chat model compacts at the same budget', () => {
  const { models } = fauxModels(solAndLuna)
  // Familiar passes settings as an object, not Pi's function form.
  const settings = harnessOptions(
    { models, chatModel: sol, modelChoices: both },
    createRegistry(),
    2_000,
  ).settings as HarnessSettings
  // Pi measures from the top of each window, so the reserves differ.
  expect(settings.compaction?.reserveTokens).toBe(14_000)
  expect(settings.compaction?.modelOverrides).toMatchObject({
    'faux/sol': { reserveTokens: 14_000 },
    'faux/luna': { reserveTokens: 62_000 },
  })
})
