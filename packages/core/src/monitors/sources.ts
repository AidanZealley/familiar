import type { JsonValue } from '@earendil-works/chord/json'
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable'
import type { FamiliarId } from '../workspace/familiars.ts'

/**
 * Where a monitor's values come from: only what can tell Familiar when it
 * changes. A webhook source is the workspace's, granted to Familiars here.
 * The other kind is a resource a connection lets clients subscribe to,
 * granted with the connection.
 */
export type WebhookSource = {
  id: string
  /** What people call it, such as "Home Assistant". */
  name: string
  /** The secret in its URL: whoever has it can push values. */
  token: string
  /** The Familiars whose monitors may read it. */
  familiars: FamiliarId[]
  created: number
}

export type SourcesState = { sources: Record<string, WebhookSource> }

/** The workspace's webhook sources. Written only by the source operations. */
export const Sources = defineDoc<SourcesState>({
  kind: 'familiar.monitors.sources',
  version: 1,
  scope: 'session',
  initial: () => ({ sources: {} }),
  checkpointWhen: () => true, // small: always store it whole
})

/**
 * A webhook source's latest body, keyed by its ID: kept because a pushed
 * value may not come again for hours. Written only by the evaluator, and
 * only when it changes; retired with its source.
 */
export const PushedValues = defineDocFamily<
  { value?: JsonValue; at?: number },
  null
>({
  kind: 'familiar.monitors.pushed',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
})

/** One value a monitor reads: a dot path into a source's latest value. */
export type SignalRef =
  | { source: string; path: string }
  /** A resource by its URI, on the MCP connection `connection`. */
  | { connection: string; resource: string; path: string }

/**
 * A source's key: what its value is kept under and, with a path, what "one
 * Familiar per signal per person" is checked by.
 */
export const sourceKey = (ref: SignalRef) =>
  'source' in ref
    ? `webhook ${ref.source}`
    : `resource ${ref.connection} ${ref.resource}`

/** A signal's key, by which "one Familiar per signal per person" is checked. */
export const signalKey = (ref: SignalRef) => `${sourceKey(ref)} ${ref.path}`

/** The longest name a source may have. */
export const SOURCE_NAME_LENGTH = 80

/** A change the rules refuse; nothing was changed. */
export class SourceError extends Error {}

/**
 * `state`'s source `id`, if it has one: the one lookup by an outside ID,
 * so an ID such as `__proto__` never reaches the prototype.
 */
export const sourceOf = (state: Readonly<SourcesState>, id: string) =>
  Object.hasOwn(state.sources, id) ? state.sources[id] : undefined

/** `state`'s source `id`, or a SourceError if there's none. */
export function existingSource(state: SourcesState, id: string) {
  const source = sourceOf(state, id)
  if (!source) {
    throw new SourceError(`No source ${id}.`)
  }
  return source
}

export function addSource(
  state: SourcesState,
  name: string,
  familiars: FamiliarId[],
  now: number,
) {
  if (!name.trim() || name.length > SOURCE_NAME_LENGTH) {
    throw new SourceError(
      `Give it a name of at most ${SOURCE_NAME_LENGTH} characters.`,
    )
  }
  const source: WebhookSource = {
    id: crypto.randomUUID(),
    name: name.trim(),
    token: Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    familiars: [...new Set(familiars)],
    created: now,
  }
  state.sources[source.id] = source
  return source
}

/** Whether `familiar` may read the webhook source `id` now. */
export const granted = (
  state: Readonly<SourcesState>,
  id: string,
  familiar: FamiliarId,
) => sourceOf(state, id)?.familiars.includes(familiar) ?? false

/** Takes `familiar` off every source: part of removing it. */
export function revokeFamiliar(state: SourcesState, familiar: FamiliarId) {
  for (const source of Object.values(state.sources)) {
    source.familiars = source.familiars.filter((id) => id !== familiar)
  }
}
