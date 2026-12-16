import type { Context } from '@earendil-works/chord/context'
import type {
  AssistantMessage,
  ModelThinkingLevel,
} from '@earendil-works/pi-ai'
import {
  AssistantEntry,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Harness,
} from '@earendil-works/pi-durable'
import {
  HANDOFF_KIND,
  MESSAGE_KIND,
  RELAY_KIND,
  SCHEDULED_KIND,
  SETUP_KIND,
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
 * What a call was for: a chat, memory's filing and tidying, a decision, or
 * a proactive call (a monitor's triage or judgement turn).
 */
export type RequestKind = 'chat' | 'memory' | 'decision' | 'proactive'

/** The kinds core records itself, which Pi's totals don't count. */
export const RECORDED_KINDS: ReadonlySet<RequestKind> = new Set([
  'decision',
  'proactive',
])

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
}

/** A Familiar conversation whose calls are read. */
export type Source = {
  conversation: ConversationId
  familiar: FamiliarId
  /** Its chat, whose calls are `chat`; else its upkeep. */
  chat: boolean
}

/** Every current Familiar's chat and upkeep: never a room log. */
export const sourcesOf = (registry: Readonly<FamiliarsState> | undefined) =>
  Object.entries(registry?.familiars ?? {}).flatMap(
    ([id, { upkeep }]): Source[] => {
      const familiar = Number(id) as FamiliarId
      return [
        { conversation: familiar, familiar, chat: true },
        { conversation: upkeep, familiar, chat: false },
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
}

export const EMPTY: Projection = { upTo: undefined, requests: [], input: {} }

/** The entry kinds a room turn, reminder or monitor set-up is delivered to a chat as. */
const INPUTS = new Set([
  MESSAGE_KIND,
  SCHEDULED_KIND,
  SETUP_KIND,
  HANDOFF_KIND,
  RELAY_KIND,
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
  for (const entry of entries) {
    if (INPUTS.has(entry.kind)) {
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
        kind: source.chat ? 'chat' : 'memory',
        provider: message.provider,
        model: message.model,
        ...(message.thinkingLevel && { thinkingLevel: message.thinkingLevel }),
        ...tokensOf(message.usage),
        ...(source.chat && input),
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
      })
    }
  }
  return { upTo: entries.at(-1)!.id, requests, input }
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
