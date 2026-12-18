import type { JsonValue } from '@earendil-works/chord/json'
import type { TranscriptContext } from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxProvider,
  type FauxModelDefinition,
} from '@earendil-works/pi-ai/providers/faux'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { MemoryStorage, type SetTimer } from '@earendil-works/pi-durable'
import { onTestFinished } from 'vitest'
import type { Author } from './conversation/message.ts'
import {
  openWorkspace,
  type RoomMessage,
  type WorkspaceOptions,
} from './index.ts'
import { withoutRecall } from './memory/recall.ts'
import type { WebhookMessage } from './monitors/index.ts'
import { replyTo } from './rooms/reply.ts'
import { parseMinute } from './time.ts'
import type { FamiliarId } from './workspace/familiars.ts'

/** Test helpers; not part of Familiar. */

export { replyTo }

/** A clock that moves only when told to, firing the timers that fall due. */
export function fakeClock(start: number) {
  let now = start
  let timers: { due: number; fire: () => void }[] = []
  const setTimer: SetTimer = (fire, delayMs, { background }) => {
    if (background) {
      return undefined
    } // only frees memory
    const timer = { due: now + delayMs, fire }
    timers.push(timer)
    return () => {
      timers = timers.filter((other) => other !== timer)
    }
  }
  const advanceTo = (time: number) => {
    now = time
    const due = timers.filter((timer) => timer.due <= now)
    timers = timers.filter((timer) => timer.due > now)
    for (const timer of due) {
      timer.fire()
    }
  }
  return {
    now: () => now,
    setTimer,
    advanceTo,
    setTime: (time: number) => {
      now = time
    },
  }
}

/** The zone tests read calendars in unless they test another. Clocks go back on 2026-10-25. */
export const TEST_ZONE = 'Europe/London'

/** The time of `YYYY-MM-DD HH:MM` in `timeZone`. */
export function timeAt(minute: string, timeZone = TEST_ZONE) {
  const at = parseMinute(minute, timeZone)
  if (at === undefined) {
    throw new Error(`${minute} doesn't exist in ${timeZone}.`)
  }
  return at
}

/** Models whose only provider is `faux`, which scripts what they say. */
export function fauxModels(definitions?: FauxModelDefinition[]) {
  const faux = fauxProvider(definitions && { models: definitions })
  const models = createModels()
  models.setProvider(faux.provider)
  return { faux, models }
}

/** Keeps committed state available after Familiar closes its storage. */
export class ReopenableStorage extends MemoryStorage {
  override async close() {}
}

const AIDAN: Author = { id: 'aidan', name: 'aidan' }

/** A code mode sandbox for a test's workspace; it starts a worker only to run a script. */
export const testSandbox = () =>
  new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 })

export type TestHostOptions = Partial<WorkspaceOptions> & {
  /** Familiar #1's name, set on every open. Default `Familiar`. */
  name?: string
  /** Familiar #1's persona, set on every open. */
  persona?: string
  /** The faux provider's models, when a test needs particular ones. */
  faux?: FauxModelDefinition[]
  /** Whose DM with Familiar #1 `dm` is. Default aidan. */
  person?: Author
}

/**
 * A workspace on faux models over storage a restart can reopen, dismissed
 * after the test, with one Familiar and a person's DM with it, aidan's
 * unless a test says whose.
 */
export async function testHost(options: TestHostOptions = {}) {
  const { faux: definitions, person = AIDAN, ...rest } = options
  const { faux, models } = fauxModels(definitions)
  let current: TestHostOptions & WorkspaceOptions = {
    models,
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    codemodeSandbox: testSandbox(),
    ...rest,
    storage: rest.storage ?? new ReopenableStorage(),
  }

  const open = async () => {
    const { name = 'Familiar', persona, ...workspaceOptions } = current
    const workspace = await openWorkspace(workspaceOptions)
    try {
      const [first] = await workspace.familiars.list()
      if (first) {
        await workspace.familiars.update(first.id, {
          name,
          persona: persona ?? null,
        })
      }
      const familiar = first
        ? workspace.familiars.get(first.id)!
        : await workspace.familiars.create({
            name,
            ...(persona !== undefined && { persona }),
            // Every plugin the test installs: each Familiar opts in.
            capabilities: {
              plugins: (workspaceOptions.plugins ?? []).map(
                (plugin) => plugin.name,
              ),
            },
          })
      const dm = (await workspace.rooms.get(
        await workspace.rooms.dm(familiar.id, person.id),
      ))!
      return { workspace, familiar, dm }
    } catch (error) {
      await workspace.dismiss()
      throw error
    }
  }

  let opened: Awaited<ReturnType<typeof open>> | undefined = await open()
  onTestFinished(() => opened?.workspace.dismiss())

  const dismiss = async () => {
    const closing = opened
    opened = undefined
    await closing?.workspace.dismiss()
  }
  const live = () => {
    if (!opened) {
      throw new Error('This workspace was dismissed.')
    }
    return opened
  }

  return {
    faux,
    models,
    storage: current.storage,
    workspace: () => live().workspace,
    familiar: () => live().familiar,
    /** The person's DM with the Familiar. */
    dm: () => live().dm,
    /** Dismisses it before the test ends, such as to read its storage. */
    dismiss,
    /**
     * Closes it and opens another over the same storage, as a restart does,
     * after `meanwhile` changes the storage, with `changes` to its options.
     */
    reopen: async (
      changes: Partial<TestHostOptions> = {},
      meanwhile?: () => Promise<void>,
    ) => {
      await dismiss()
      await meanwhile?.()
      current = { ...current, ...changes }
      opened = await open()
      return opened
    },
    /** Posts `message` to the DM and waits for the reply. */
    send: async (message: RoomMessage) => {
      const { dm } = live()
      return replyTo(dm, await dm.post(message))
    },
    /** Posts `text` from `author` to the DM and waits for the reply. */
    say: async (text: string, author: Author = AIDAN) => {
      const { dm } = live()
      // Each test message starts differently; a request ID has a bound.
      const entry = await dm.post({
        author,
        text,
        requestId: text.slice(0, 128),
      })
      await replyTo(dm, entry)
    },
  }
}

export type TestHost = Awaited<ReturnType<typeof testHost>>

/** A workspace's Familiar on faux models and memory storage, dismissed after the test. */
export const testFamiliar = async (options: TestHostOptions = {}) =>
  (await testHost(options)).familiar()

/** The input a request answers: its last user message, without any recall note. */
export const inputOf = (context: TranscriptContext) =>
  context.messages
    .map(withoutRecall)
    .map((message) =>
      message.role !== 'user'
        ? ''
        : typeof message.content === 'string'
          ? message.content
          : message.content
              .map((part) => (part.type === 'text' ? part.text : ''))
              .join(''),
    )
    .findLast((text) => text) ?? ''

/** The tools a request offers, as its system messages add and remove them. */
export const offeredTools = (context: TranscriptContext) => {
  const tools = new Set<string>()
  for (const message of context.messages) {
    if (message.role === 'system') {
      message.toolsAdded?.forEach((tool) => tools.add(tool.name))
      message.toolsRemoved?.forEach((tool) => tools.delete(tool.name))
    }
  }
  return [...tools]
}

/**
 * A webhook named Home, switched on for `familiars`, and `send` to send it
 * messages: that something happened, unless `message` says otherwise.
 */
export async function homeWebhook(host: TestHost, ...familiars: FamiliarId[]) {
  const { webhooks } = host.workspace().monitors
  const webhook = await webhooks.add({ name: 'Home' })
  for (const familiar of familiars) {
    await webhooks.use(webhook.id, familiar, true)
  }
  return {
    ...webhook,
    send: (value: JsonValue, message: Partial<WebhookMessage> = {}) =>
      host
        .workspace()
        .monitors.receive(webhook.token, { kind: 'event', value, ...message }),
  }
}
