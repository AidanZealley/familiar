import type { Credential } from '@familiar-ai/core/models'
import { expect, test, vi } from 'vitest'
import { durableCredentialStore, durableSecretStore } from './stores.ts'

// The workerd tests keep an MCP token in a real object through a reload.
// These cover what's stored, a lost key and overlapping refreshes.

const newKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))

/** The parts of a Durable Object's storage the stores touch. */
function fakeStorage() {
  const kept = new Map<string, Uint8Array>()
  const storage = {
    kv: {
      get: (name: string) => kept.get(name),
      put: (name: string, value: Uint8Array) => void kept.set(name, value),
      delete: (name: string) => kept.delete(name),
      list: ({ prefix }: { prefix: string }) =>
        [...kept].filter(([name]) => name.startsWith(prefix)),
    },
    transaction: <T>(work: () => Promise<T>) => work(),
  } as unknown as DurableObjectStorage
  return { kept, storage }
}

const login = (access: string): Credential => ({
  type: 'oauth',
  access,
  refresh: 'r',
  expires: 0,
})

test('values are stored encrypted, bound to their names, and read as unset under another key', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { kept, storage } = fakeStorage()
  const key = newKey()
  const home = { kind: 'mcp', name: 'home' } as const
  const other = { kind: 'mcp', name: 'other' } as const
  const secrets = durableSecretStore(storage, key)
  await secrets.set(home, 'token', 'plain-token')
  await secrets.set(other, 'token', 'other-token')

  expect(await durableSecretStore(storage, key).get(home, 'token')).toBe(
    'plain-token',
  )
  const [[homeName, sealed], [otherName]] = [...kept]
  expect(new TextDecoder().decode(sealed)).not.toContain('plain-token')

  // Moved to another's place, it isn't accepted there.
  kept.set(otherName, kept.get(homeName)!)
  expect(await secrets.get(other, 'token')).toBeUndefined()

  // With the key lost, it can be entered again.
  const replaced = durableSecretStore(storage, newKey())
  expect(await replaced.get(home, 'token')).toBeUndefined()
  await replaced.set(home, 'token', 'again')
  expect(await replaced.get(home, 'token')).toBe('again')

  expect(() => durableSecretStore(storage, 'too short')).toThrow('32 bytes')
})

test('overlapping refreshes each see the one before, and signing out waits for them', async () => {
  const { storage } = fakeStorage()
  const key = newKey()
  const credentials = durableCredentialStore(storage, key)
  await credentials.modify('openai', async () => login('a'))

  const seen: unknown[] = []
  const refresh = (next: string) =>
    credentials.modify('openai', async (current) => {
      seen.push(current)
      await new Promise((resolve) => setTimeout(resolve))
      return login(next)
    })
  await Promise.all([refresh('b'), refresh('c')])
  expect(seen).toEqual([login('a'), login('b')])

  const reopened = durableCredentialStore(storage, key)
  expect(await reopened.read('openai')).toEqual(login('c'))
  expect(await reopened.list()).toEqual([
    { providerId: 'openai', type: 'oauth' },
  ])

  await Promise.all([refresh('d'), credentials.delete('openai')])
  expect(await credentials.read('openai')).toBeUndefined()
})
