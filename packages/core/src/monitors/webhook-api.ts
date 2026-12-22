import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness, Tx } from '@earendil-works/pi-durable'
import { Familiars, type FamiliarId } from '../workspace/familiars.ts'
import type { Evaluator } from './evaluator.ts'
import { readsThrough, removeReaders } from './monitors.ts'
import {
  addWebhook,
  existingWebhook,
  newestOf,
  useWebhook,
  usesWebhook,
  WebhookError,
  Webhooks,
  WebhookValues,
  type LatestValue,
  type Received,
  type Webhook,
  type WebhookMessage,
} from './webhooks.ts'

/** A webhook as its settings list it. */
export type WebhookView = Webhook & {
  /** When its last message came; absent before the first. */
  last?: number
  /** How many monitors read it, and so end with it. */
  monitors: number
}

/** The workspace's webhooks, and the way in for their messages. */
export type WebhookApi = {
  webhooks: {
    list(): Promise<WebhookView[]>
    /**
     * Adds one, switched off for every Familiar. Throws a WebhookError for
     * a bad name.
     */
    add(webhook: { name: string }): Promise<Webhook>
    /**
     * Removes it, ending the monitors that read it. Throws a WebhookError,
     * changing nothing, when there's no such webhook.
     */
    remove(id: string): Promise<void>
    /**
     * Switches it on or off for `familiar` alone; off ends the Familiar's
     * monitors that read it. Throws as `remove`.
     */
    use(id: string, familiar: FamiliarId, on: boolean): Promise<void>
    /** Its latest value about each subject, newest first. Throws as `remove`. */
    values(id: string): Promise<LatestValue[]>
  }
  /**
   * A message to the webhook with `token`: stored and evaluated, in one
   * commit, before this resolves to `stored`. `unknown` when no webhook has
   * that token; `full` when it would be one subject too many.
   */
  receive(token: string, message: WebhookMessage): Promise<Received>
}

export function createWebhookApi(harness: Harness, evaluator: Evaluator) {
  const context = BACKGROUND_CONTEXT
  /** Changes the webhooks through the evaluator, their copy's one writer. */
  const changeWebhook = (
    id: string,
    change: (webhook: Webhook, tx: Tx) => void | Promise<void>,
  ) =>
    evaluator.change(async (tx) =>
      change(existingWebhook(await tx.doc(Webhooks), id), tx),
    )

  const storedValues = async (id: string) =>
    (await harness.snapshot(WebhookValues, id, context))?.values ?? []

  const valuesOf = async (id: string) =>
    (await storedValues(id)).toSorted((a, b) => b.at - a.at)

  const allWebhooks = async () =>
    (await harness.snapshot(Webhooks, context)) ?? { webhooks: {} }

  const api: WebhookApi = {
    webhooks: {
      list: async () => {
        const { webhooks } = await allWebhooks()
        return Promise.all(
          Object.values(webhooks).map(async (webhook) => {
            const last = newestOf(await storedValues(webhook.id))?.at
            return {
              ...webhook,
              ...(last !== undefined && { last }),
              monitors: evaluator
                .monitors()
                .filter((monitor) =>
                  readsThrough(monitor, { webhook: webhook.id }),
                ).length,
            }
          }),
        )
      },
      add: ({ name }) =>
        evaluator.change(async (tx) =>
          addWebhook(await tx.doc(Webhooks), name),
        ),
      // Losing a webhook ends the monitors that read it.
      remove: (id) =>
        changeWebhook(id, async ({ familiars }, tx) => {
          await removeReaders(tx, { webhook: id }, [...familiars])
          await tx.retireDoc(WebhookValues, id)
          delete (await tx.doc(Webhooks)).webhooks[id]
        }),
      use: (id, familiar, on) =>
        changeWebhook(id, async (webhook, tx) => {
          if (!Object.hasOwn((await tx.doc(Familiars)).familiars, familiar)) {
            throw new WebhookError(`No Familiar ${familiar}.`)
          }
          useWebhook(webhook, familiar, on)
          if (!on) {
            await removeReaders(tx, { webhook: id }, [familiar])
          }
        }),
      values: async (id) => {
        existingWebhook(await allWebhooks(), id)
        return valuesOf(id)
      },
    },
    receive: async (token, message) => {
      const { webhooks } = await allWebhooks()
      const webhook = Object.values(webhooks).find(
        (webhook) => webhook.token === token,
      )
      return webhook ? evaluator.receive(webhook.id, message) : 'unknown'
    },
  }

  /** The webhooks `familiar` may read, with their latest values. */
  const readableWebhooks = async (familiar: FamiliarId) => {
    const state = await allWebhooks()
    return Promise.all(
      Object.values(state.webhooks)
        .filter(({ id }) => usesWebhook(state, id, familiar))
        .map(async ({ id, name }) => ({
          id,
          name,
          values: await valuesOf(id),
        })),
    )
  }

  /**
   * The webhook `id`'s latest value about `subject`, or of messages with
   * none; `unavailable` if it isn't switched on for `familiar`.
   */
  const latestOf = async (
    familiar: FamiliarId,
    id: string,
    subject: string | undefined,
  ) =>
    usesWebhook(await allWebhooks(), id, familiar)
      ? (await storedValues(id)).find((value) => value.subject === subject)
      : ('unavailable' as const)

  return { api, readableWebhooks, latestOf }
}
