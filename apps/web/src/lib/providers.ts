import type {
  AccountState,
  FamiliarSummary,
  ModelDefaults,
  ModelOption,
} from '@familiar-ai/client'
import { queryOptions } from '@tanstack/react-query'
import { check } from './http'
import { keyOf } from './models'

/** A model provider that takes an API key, and whether it has a credential. */
export type ProviderKey = { id: string; name: string; set: boolean }

/**
 * Model providers' API keys, which the daemon saves in its encrypted
 * credential store. Null where nothing serves them: the host manages its
 * models' credentials itself.
 */
export const providerKeysQuery = queryOptions({
  queryKey: ['provider-keys'],
  queryFn: async (): Promise<ProviderKey[] | null> => {
    const response = await fetch('/api/providers')
    if (response.status === 404) {
      return null
    }
    await check(response)
    return (await response.json()) as ProviderKey[]
  },
})

/** Saves `id`'s key, or removes it with null. Write-only: no key comes back. */
export async function setProviderKey(id: string, key: string | null) {
  await check(
    await fetch(`/api/providers/${encodeURIComponent(id)}/key`, {
      method: key === null ? 'DELETE' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: key === null ? undefined : JSON.stringify({ key }),
    }),
  )
}

/**
 * Which of `familiars` can't answer because their chat model needs the
 * account's sign-in and it isn't signed in. One whose own model isn't
 * offered runs on the default, as core decides it. Other providers need no
 * such check: their models are offered only with a key.
 */
export const needingSignIn = (
  account: AccountState | null | undefined,
  familiars: readonly FamiliarSummary[],
  defaults:
    | (Pick<ModelDefaults, 'chat'> & { options: readonly ModelOption[] })
    | undefined,
) => {
  if (!account || account.status === 'signed-in' || !defaults) {
    return []
  }
  return familiars.filter(({ chatModel }) => {
    const own =
      chatModel &&
      defaults.options.find(({ model }) => keyOf(model) === keyOf(chatModel))
    return (own?.model ?? defaults.chat).provider === account.provider
  })
}

/**
 * The IDs of providers that are connected while none of their models are
 * offered: Familiar reads which to offer at startup, so they wait for a
 * restart.
 */
export const awaitingRestart = (
  account: AccountState | null | undefined,
  keys: readonly ProviderKey[] | null | undefined,
  options: readonly ModelOption[] | undefined,
) =>
  options
    ? [
        ...(account?.status === 'signed-in' ? [account.provider] : []),
        ...(keys ?? []).filter(({ set }) => set).map(({ id }) => id),
      ].filter((id) => !options.some(({ model }) => model.provider === id))
    : []
