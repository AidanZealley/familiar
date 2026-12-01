import type { ModelRef } from '@familiar-ai/core'
import { expect, test, vi } from 'vitest'
import { modelChoicesIn } from './model-choices.ts'
import { offeredModels, providerModels } from './models.ts'

vi.mock('./config.ts', () => ({ config: { explicit: {} } }))

const choices = [
  { model: { provider: 'openai', modelId: 'sol' }, thinkingLevel: 'low' },
  { model: { provider: 'openai', modelId: 'luna' }, thinkingLevel: 'low' },
  { model: { provider: 'anthropic', modelId: 'opus' }, thinkingLevel: 'low' },
] as const
const withCredentials = (...providers: string[]) => ({
  checkAuth: async (provider: string) =>
    providers.includes(provider) ? { type: 'api_key' as const } : undefined,
})

test('offers the providers with credentials, else ChatGPT to sign in to', async () => {
  const anthropic = await offeredModels(withCredentials('anthropic'), choices)
  expect(anthropic.modelChoices).toEqual([choices[2]])
  expect(anthropic.chatModel).toEqual(choices[2].model)

  const none = await offeredModels(withCredentials(), choices)
  expect(none.modelChoices).toEqual([choices[0], choices[1]])

  // The configured OpenAI model, while it's offered.
  const both = await offeredModels(
    withCredentials('openai', 'anthropic'),
    choices,
    'luna',
  )
  expect(both.modelChoices).toEqual(choices)
  expect(both.chatModel).toEqual(choices[1].model)

  // The setting may name an earlier version, as nothing rewrites it.
  const luna = {
    ...choices[1],
    replaces: ({ modelId }: ModelRef) => modelId === 'old-luna',
  }
  const older = await offeredModels(
    withCredentials('openai'),
    [choices[0], luna],
    'old-luna',
  )
  expect(older.chatModel).toEqual(luna.model)
})

// A Pi upgrade can change which models are offered, so a change shows here.
test('offers the newest of each family, at a level it supports', () => {
  const models = providerModels()
  const choices = modelChoicesIn(models)
  for (const { model, thinkingLevel } of choices) {
    const found = models.getModel(model.provider, model.modelId)
    expect(found, `${model.provider}/${model.modelId}`).toBeDefined()
    expect(found?.thinkingLevelMap?.[thinkingLevel]).not.toBeNull()
  }
  expect(choices.map(({ model }) => `${model.provider}/${model.modelId}`))
    .toMatchInlineSnapshot(`
    [
      "openai/gpt-6.2-sol",
      "openai/gpt-6.1-terra",
      "openai/gpt-6-luna",
      "openai/gpt-6.2-astra",
      "anthropic/claude-fable-5-2",
      "anthropic/claude-opus-5-5",
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-haiku-5-5",
      "google/gemini-4-argon",
      "google/gemini-4-carbon",
      "google/gemini-4-neon",
      "google/gemini-4-hydrogen",
      "google/gemini-3.8-flash",
      "google/gemini-flash-lite-latest",
      "xai/grok-4.7",
      "openrouter/deepseek/deepseek-v4-pro",
      "openrouter/moonshotai/kimi-k3",
      "openrouter/z-ai/glm-5.3",
      "openrouter/minimax/minimax-m3",
      "openrouter/qwen/qwen3.8-2.4t-a95b",
    ]
  `)
})

test('a family replaces its other versions, and nothing else', () => {
  const choices = modelChoicesIn(providerModels())
  const replacedBy = (provider: string, modelId: string) =>
    choices
      .filter(({ replaces }) => replaces?.({ provider, modelId }))
      .map(({ model }) => model.modelId)
  const [sol] = choices
  expect(replacedBy('openai', 'gpt-5.6-sol')).toEqual([sol.model.modelId])
  expect(replacedBy('openai', sol.model.modelId)).toEqual([])
  expect(replacedBy('openai', 'gpt-6.1-sol-healthcare')).toEqual([])
  expect(replacedBy('openrouter', 'gpt-5.6-sol')).toEqual([])
  expect(replacedBy('anthropic', 'claude-opus-4-5-20251101')).toEqual([])
})
