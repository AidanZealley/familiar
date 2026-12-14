import { DurableObjectSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import type { SecretStore } from '@familiar-ai/core'
import type { Credential, CredentialStore } from '@familiar-ai/core/models'

/**
 * Values in the object's own storage, each encrypted with AES-256-GCM under
 * `key`, 32 bytes in base64, and bound to its name, so one can't stand in
 * for another. One that `key` can't decrypt reads as unset, so after losing
 * the key the owner enters each again.
 */
function encryptedValues(storage: DurableObjectStorage, key: string) {
  const imported = importKey(key)
  // Changes go through the database queue Pi's commits use, so they land in
  // the order asked and a rolled-back commit can't take one with it.
  const database = new DurableObjectSqliteDatabase(storage)

  const open = async (name: string, sealed: Uint8Array) => {
    try {
      const value = await crypto.subtle.decrypt(
        cipher(name, sealed.slice(0, NONCE_BYTES)),
        await imported,
        sealed.slice(NONCE_BYTES),
      )
      return new TextDecoder().decode(value)
    } catch {
      console.error(`${name} can't be decrypted with this key.`)
      return undefined
    }
  }

  return {
    get: async (name: string) => {
      const sealed = storage.kv.get<Uint8Array>(name)
      return sealed && open(name, sealed)
    },
    set: (name: string, value: string) =>
      database.transaction(async () => {
        const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
        const encrypted = await crypto.subtle.encrypt(
          cipher(name, nonce),
          await imported,
          new TextEncoder().encode(value),
        )
        const sealed = new Uint8Array(NONCE_BYTES + encrypted.byteLength)
        sealed.set(nonce)
        sealed.set(new Uint8Array(encrypted), NONCE_BYTES)
        storage.kv.put(name, sealed)
      }),
    delete: (name: string) =>
      database.transaction(async () => {
        storage.kv.delete(name)
      }),
    names: (prefix: string) =>
      Array.from(storage.kv.list({ prefix }), ([name]) => name),
  }
}

const NONCE_BYTES = 12

const cipher = (name: string, iv: Uint8Array<ArrayBuffer>) => ({
  name: 'AES-GCM',
  iv,
  additionalData: new TextEncoder().encode(name),
})

/** Throws at once for a missing or malformed key, rather than on first use. */
function importKey(key: string) {
  let bytes: Uint8Array<ArrayBuffer> | undefined
  try {
    bytes = Uint8Array.from(atob(key), (char) => char.charCodeAt(0))
  } catch {
    // Not base64, so refused below.
  }
  if (bytes?.length !== 32) {
    throw new Error(
      'The encryption key must be 32 bytes in base64, as `openssl rand -base64 32` makes.',
    )
  }
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
}

/**
 * Plugins' and MCP servers' secrets, and those plugins keep for each
 * Familiar, encrypted in the object's storage: for `openWorkspace`'s
 * `secrets`. Keep `key` in a Worker secret.
 */
export function durableSecretStore(
  storage: DurableObjectStorage,
  key: string,
): SecretStore {
  const values = encryptedValues(storage, key)
  const nameOf = (
    { kind, name }: Parameters<SecretStore['get']>[0],
    secret: string,
  ) => `familiar.secret:${JSON.stringify([kind, name, secret])}`
  return {
    get: (connection, secret) => values.get(nameOf(connection, secret)),
    set: (connection, secret, value) =>
      values.set(nameOf(connection, secret), value),
    delete: (connection, secret) => values.delete(nameOf(connection, secret)),
  }
}

const CREDENTIAL = 'familiar.credential:'

/**
 * Model providers' credentials, such as a ChatGPT login, encrypted in the
 * object's storage: for `createModels`. Keep `key` in a Worker secret, and
 * make one store per object. Pi refreshes a login through `modify`, which
 * awaits the refresh, so changes queue to keep one from overwriting another.
 */
export function durableCredentialStore(
  storage: DurableObjectStorage,
  key: string,
): CredentialStore {
  const values = encryptedValues(storage, key)
  const read = async (providerId: string) => {
    const value = await values.get(CREDENTIAL + providerId)
    return value === undefined ? undefined : (JSON.parse(value) as Credential)
  }

  let queue: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work)
    queue = result.catch(() => {})
    return result
  }

  return {
    read,
    list: async () => {
      const ids = values
        .names(CREDENTIAL)
        .map((name) => name.slice(CREDENTIAL.length))
      const found = await Promise.all(
        ids.map(async (providerId) => {
          const credential = await read(providerId)
          return credential && { providerId, type: credential.type }
        }),
      )
      return found.filter((info) => info !== undefined)
    },
    modify: (providerId, change) =>
      inOrder(async () => {
        const current = await read(providerId)
        const next = await change(current)
        if (next === undefined) {
          return current
        }
        await values.set(CREDENTIAL + providerId, JSON.stringify(next))
        return next
      }),
    delete: (providerId) =>
      inOrder(() => values.delete(CREDENTIAL + providerId)),
  }
}
