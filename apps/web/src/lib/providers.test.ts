import type { AccountState, ModelOption } from '@familiar-ai/client'
import { expect, test, vi } from 'vitest'
import { awaitingRestart, needingSignIn } from './providers'
import { asId } from './workspace'

// Without the app's workspace connection, which opens on import.
vi.mock('./familiar', () => ({}))

const option = (provider: string): ModelOption => ({
  model: { provider, modelId: 'm' },
  name: provider,
  thinkingLevel: 'medium',
  thinkingLevels: ['medium'],
})
const account = (status: 'signed-in' | 'signed-out' | 'expired') =>
  ({ provider: 'openai', status }) satisfies AccountState
const on = (id: number, provider?: string) => ({
  id: asId(id),
  name: `F${id}`,
  ...(provider && { chatModel: { provider, modelId: 'm' } }),
})

test('only Familiars on the account’s provider need its sign-in', () => {
  const familiars = [
    on(1), // follows the default
    on(2, 'openai'),
    on(3, 'anthropic'),
    on(4, 'google'), // no longer offered, so it follows the default too
  ]
  const needing = (
    state: AccountState | null | undefined,
    defaultProvider: string,
  ) =>
    needingSignIn(state, familiars, {
      chat: {
        provider: defaultProvider,
        modelId: 'm',
        thinkingLevel: 'medium',
      },
      options: [option('openai'), option('anthropic')],
    }).map(({ id }) => id)

  expect(needing(account('signed-out'), 'openai')).toEqual([1, 2, 4])
  expect(needing(account('expired'), 'anthropic')).toEqual([2])
  expect(needing(account('signed-in'), 'openai')).toEqual([])
  expect(needing(null, 'openai')).toEqual([]) // the host offers no sign-in
})

test('a provider connected since startup waits for a restart', () => {
  const key = (id: string, set: boolean) => ({ id, name: id, set })
  const keys = [key('anthropic', true), key('google', false)]

  // ChatGPT's models are offered before any provider is connected.
  expect(
    awaitingRestart(account('signed-in'), keys, [option('openai')]),
  ).toEqual(['anthropic'])
  expect(
    awaitingRestart(account('signed-in'), keys, [option('anthropic')]),
  ).toEqual(['openai'])
  expect(
    awaitingRestart(account('signed-out'), keys, [option('anthropic')]),
  ).toEqual([])
})
