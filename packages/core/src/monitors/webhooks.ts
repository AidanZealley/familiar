import type { JsonValue } from '@earendil-works/chord/json'
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable'
import type { FamiliarId } from '../workspace/familiars.ts'

/**
 * A URL another app calls to tell the workspace something, which Familiars
 * switched on for it can watch. It has no type: whether a monitor watches
 * its latest value or each message is the monitor's (see `Trigger`).
 */
export type Webhook = {
  id: string
  /** What people call it, such as the app that sends to it. */
  name: string
  /** The secret in its URL: whoever has it can send messages. */
  token: string
  /** The Familiars it's switched on for, whose monitors may read it. */
  familiars: FamiliarId[]
  created: number
}

export type WebhooksState = { webhooks: Record<string, Webhook> }

/** The workspace's webhooks. Written only by the webhook operations. */
export const Webhooks = defineDoc<WebhooksState>({
  kind: 'familiar.webhooks',
  version: 1,
  scope: 'session',
  initial: () => ({ webhooks: {} }),
  checkpointWhen: () => true, // small: always store it whole
})

/** A message sent to a webhook. */
export type WebhookMessage = {
  /**
   * `event`: something happened. `value`: this is the value now, such as
   * from a sender catching up after a restart. Both become the latest
   * value; only an event can fire an event monitor.
   */
  kind: 'event' | 'value'
  /** Which thing it's about, for a webhook that tells of several. */
  subject?: string
  value: JsonValue
}

/** What became of a message; `full`: one subject too many. */
export type Received = 'stored' | 'unknown' | 'full'

/** The latest message about a subject, or of those with none. */
export type LatestValue = { subject?: string; value: JsonValue; at: number }

/**
 * A webhook's latest values, keyed by its ID, one per subject: kept because
 * a value may not come again for hours. Written only by the evaluator, as
 * each message arrives; retired with its webhook.
 */
export const WebhookValues = defineDocFamily<{ values: LatestValue[] }, null>({
  kind: 'familiar.webhooks.values',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({ values: [] }),
  // Hundreds of subjects may change one at a time: store each change.
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 50,
})

export const WEBHOOK_LIMITS = {
  name: 80,
  /** Characters in a subject. */
  subject: 200,
  /** Subjects a webhook keeps a value for. */
  subjects: 500,
  /** Bytes in a message's body: a value, not a document. */
  body: 64 * 1024,
} as const

/** A change the rules refuse; nothing was changed. */
export class WebhookError extends Error {}

/**
 * `state`'s webhook `id`, if it has one: the one lookup by an outside ID,
 * so an ID such as `__proto__` never reaches the prototype.
 */
export const webhookOf = (state: Readonly<WebhooksState>, id: string) =>
  Object.hasOwn(state.webhooks, id) ? state.webhooks[id] : undefined

/** `state`'s webhook `id`, or a WebhookError if there's none. */
export function existingWebhook(state: WebhooksState, id: string) {
  const webhook = webhookOf(state, id)
  if (!webhook) {
    throw new WebhookError(`No webhook ${id}.`)
  }
  return webhook
}

/** Adds a webhook, off for every Familiar. */
export function addWebhook(state: WebhooksState, name: string, now: number) {
  if (!name.trim() || name.length > WEBHOOK_LIMITS.name) {
    throw new WebhookError(
      `Give it a name of at most ${WEBHOOK_LIMITS.name} characters.`,
    )
  }
  const webhook: Webhook = {
    id: crypto.randomUUID(),
    name: name.trim(),
    token: Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    familiars: [],
    created: now,
  }
  state.webhooks[webhook.id] = webhook
  return webhook
}

/** Switches `webhook` on or off for `familiar` alone. */
export function useWebhook(
  webhook: Webhook,
  familiar: FamiliarId,
  on: boolean,
) {
  const others = webhook.familiars.filter((id) => id !== familiar)
  webhook.familiars = on ? [...others, familiar] : others
}

/** Whether `familiar` may read the webhook `id` now. */
export const usesWebhook = (
  state: Readonly<WebhooksState>,
  id: string,
  familiar: FamiliarId,
) => webhookOf(state, id)?.familiars.includes(familiar) ?? false

/** Switches every webhook off for `familiar`: part of removing it. */
export function revokeFamiliar(state: WebhooksState, familiar: FamiliarId) {
  for (const webhook of Object.values(state.webhooks)) {
    useWebhook(webhook, familiar, false)
  }
}

/** The newest of `values`, or of those about `subject` if one is given. */
export const newestOf = (values: readonly LatestValue[], subject?: string) =>
  values
    .filter((value) => subject === undefined || value.subject === subject)
    .reduce<LatestValue | undefined>(
      (newest, value) => (newest && newest.at > value.at ? newest : value),
      undefined,
    )

/** A message's value or a resource's, as a monitor names it. */
export type Source =
  /** A webhook's latest value about `subject`, or of messages with none. */
  | { webhook: string; subject?: string }
  /** A resource by its URI, on the MCP connection `connection`. */
  | { connection: string; resource: string }

/** One value a monitor reads: a dot path into a source's latest value. */
export type SignalRef = Source & { path: string }

/** A source's key: what its value is kept under. */
export const sourceKey = (source: Source) =>
  'webhook' in source
    ? `webhook ${source.webhook}${source.subject === undefined ? '' : ` ${JSON.stringify(source.subject)}`}`
    : `resource ${source.connection} ${source.resource}`

/** A signal's key, by which state monitors are told apart. */
export const signalKey = (ref: SignalRef) => `${sourceKey(ref)} ${ref.path}`
