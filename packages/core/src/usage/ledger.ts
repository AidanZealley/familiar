import type { Context } from '@earendil-works/chord/context'
import type {
  AssistantMessage,
  ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import {
  AssistantEntry,
  ResetEntry,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Harness,
} from '@earendil-works/pi-durable'
import {
  HANDOFF_KIND,
  JOB_KIND,
  MESSAGE_KIND,
  RELAY_KIND,
  SCHEDULED_KIND,
  type InRoom,
} from '../conversation/message.ts'
import type { RoomId } from '../rooms/rooms.ts'
import { DecisionEntry, ProactiveEntry } from '../workspace/decisions.ts'
import type { FamiliarId, FamiliarsState } from '../workspace/familiars.ts'

/**
 * Every model call a Familiar made, read from its conversations' entries:
 * its chat's replies, its upkeep's memory calls, and the decision calls
 * charged to it. Pi writes the replies and their spend; core only reads
 * them, keeping a projection of each conversation in memory (see the
 * state model in the plan): the fold of its entries up to an entry ID.
 * Entries never change once written, so a projection is final up to that
 * ID, and each read folds on only what was appended since.
 *
 * Room logs aren't read: they hold no calls, and their image replies make
 * them the largest conversations.
 */

/**
 * What a call was for: a chat, a background job, memory's filing and
 * tidying, a decision, or a proactive call (a monitor's judgement turn).
 */
export type RequestKind = 'chat' | 'job' | 'memory' | 'decision' | 'proactive'

/** A call's tokens and their cost at the model catalogue's price. */
export type Tokens = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  cost: number
}

/** One model call, as the requests list shows it. */
export type UsageRequest = Tokens & {
  /** The entry that records it. IDs grow with every entry, in every conversation. */
  entry: EntryId
  /** When it was made, in ms since the epoch. */
  at: number
  familiar: FamiliarId
  kind: RequestKind
  provider: string
  model: string
  thinkingLevel?: ModelThinkingLevel
  /**
   * A chat call's room, and the room entry its turn answered: the `cause`
   * of the reply it led to. Absent for a reminder delivered straight to
   * the chat.
   */
  room?: RoomId
  cause?: EntryId
  /**
   * The reset that began the call this request is part of, for a call that
   * makes several (an automatic monitor's set-up): the cap counts calls.
   */
  call?: EntryId
  /**
   * Recorded by core itself (a decision or judgement turn), so
   * Pi's totals don't count it. A set-up step's requests are Pi's: they
   * run in the `watching` conversation, though their kind is proactive.
   */
  recorded?: true
}

/** A Familiar conversation whose calls are read. */
export type Source = {
  conversation: ConversationId
  familiar: FamiliarId
  /** What its calls are: its chat, its jobs, its upkeep (memory), or its set-up (proactive). */
  kind: 'chat' | 'job' | 'memory' | 'proactive'
}

/** Every current Familiar's chat, jobs, upkeep and set-up: never a room log. */
export const sourcesOf = (registry: Readonly<FamiliarsState> | undefined) =>
  Object.entries(registry?.familiars ?? {}).flatMap(
    ([id, { upkeep, watching, work }]): Source[] => {
      const familiar = Number(id) as FamiliarId
      return [
        { conversation: familiar, familiar, kind: 'chat' },
        { conversation: upkeep, familiar, kind: 'memory' },
        ...(watching === undefined
          ? []
          : [{ conversation: watching, familiar, kind: 'proactive' as const }]),
        ...(work === undefined
          ? []
          : [{ conversation: work, familiar, kind: 'job' as const }]),
      ]
    },
  )

/** The fold of a conversation's entries up to `upTo`. Never changed, only replaced. */
export type Projection = {
  readonly upTo: EntryId | undefined
  /** Its calls, oldest first. */
  readonly requests: readonly UsageRequest[]
  /** Where the newest input to a chat came from, for the calls answering it. */
  readonly input: Pick<UsageRequest, 'room' | 'cause'>
  /** The newest reset of a set-up conversation: the call its requests belong to. */
  readonly call?: EntryId
}

export const EMPTY: Projection = { upTo: undefined, requests: [], input: {} }

/** The entry kinds a room turn or reminder is delivered to a chat as. */
const INPUTS = new Set([
  MESSAGE_KIND,
  SCHEDULED_KIND,
  HANDOFF_KIND,
  RELAY_KIND,
  JOB_KIND,
])

export const tokensOf = (usage: {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  cost: { total: number }
}): Tokens => ({
  input: usage.input,
  cacheRead: usage.cacheRead,
  cacheWrite: usage.cacheWrite,
  output: usage.output,
  cost: usage.cost.total,
})

/** `projection` with `entries`, the next of `source`'s in order, folded on. */
export function fold(
  projection: Projection,
  source: Source,
  entries: readonly EntryRecord[],
): Projection {
  if (!entries.length) {
    return projection
  }
  const requests = [...projection.requests]
  let input = projection.input
  let call = projection.call
  const chat = source.kind === 'chat'
  for (const entry of entries) {
    if (ResetEntry.is(entry)) {
      call = entry.id
    } else if (INPUTS.has(entry.kind)) {
      const { room, entry: cause } = (entry.data ?? {}) as InRoom
      input = {
        ...(room !== undefined && { room }),
        ...(cause !== undefined && { cause }),
      }
    } else if (AssistantEntry.is(entry)) {
      const message = entry.model![0] as AssistantMessage
      requests.push({
        entry: entry.id,
        at: message.timestamp,
        familiar: source.familiar,
        kind: source.kind,
        provider: message.provider,
        model: message.model,
        ...(message.thinkingLevel && { thinkingLevel: message.thinkingLevel }),
        ...tokensOf(message.usage),
        ...(chat && input),
        ...(source.kind === 'proactive' && call !== undefined && { call }),
      })
    } else if (DecisionEntry.is(entry) || ProactiveEntry.is(entry)) {
      const { provider, model, at, usage } = entry.data
      requests.push({
        entry: entry.id,
        at,
        familiar: source.familiar,
        kind: DecisionEntry.is(entry) ? 'decision' : 'proactive',
        provider,
        model,
        ...tokensOf(usage),
        recorded: true,
      })
    }
  }
  return {
    upTo: entries.at(-1)!.id,
    requests,
    input,
    ...(call !== undefined && { call }),
  }
}

/**
 * `projection` brought up to date: every entry `source` has after `upTo`,
 * oldest first, folded on a page at a time. Reads outside any commit, so
 * it never holds up the Familiar.
 */
export async function refresh(
  harness: Harness,
  source: Source,
  projection: Projection,
  context: Context,
): Promise<Projection> {
  const conversation = await harness.conversation(source.conversation, context)
  if (!conversation) {
    return projection
  }
  const query = {
    order: 'ascending',
    ...(projection.upTo !== undefined && {
      minEntryId: (projection.upTo + 1) as EntryId,
    }),
  } as const
  let cursor: Cursor | undefined
  do {
    const page = await conversation.entries(query, 200, cursor, context)
    projection = fold(projection, source, page.items)
    cursor = page.next
  } while (cursor)
  return projection
}
