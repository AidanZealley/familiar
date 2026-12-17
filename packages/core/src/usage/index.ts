import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  UsageDoc,
  type ConversationId,
  type EntryId,
  type Harness,
} from '@earendil-works/pi-durable'
import { Familiars } from '../workspace/familiars.ts'
import {
  EMPTY,
  RECORDED_KINDS,
  refresh,
  sourcesOf,
  tokensOf,
  type Projection,
  type RequestKind,
  type Source,
  type Tokens,
  type UsageRequest,
} from './ledger.ts'
import {
  addTokens,
  NO_TOKENS,
  spansOf,
  summarize,
  type WindowUsage,
} from './summary.ts'

export type { RequestKind, Tokens, UsageRequest } from './ledger.ts'
export type { Spend, Totals, UsageBin, WindowUsage } from './summary.ts'

/** Spend since the workspace began, from Pi's running totals. */
export type LifetimeUsage = {
  /**
   * Every model call: Pi's totals for every conversation, Familiars since
   * removed included, plus the current Familiars' decision and proactive
   * calls, which core records itself.
   */
  spend: Tokens
  /**
   * The part of `spend` that summarized the current Familiars' chats when
   * they compacted. Pi records no entry for a summary, so its spend has no
   * time and is in no window: it's Pi's totals less every call it has an
   * entry for.
   */
  compaction: Tokens
  /** When the oldest call a window can show was made; absent before any. */
  since?: number
}

/** A window of `days` days ending now, and the lifetime totals. */
export type UsageSummary = WindowUsage & {
  days: number
  lifetime: LifetimeUsage
}

/** A page of calls, newest first, and the `before` that continues it. */
export type UsagePage = { requests: UsageRequest[]; next?: EntryId }

export type UsageApi = {
  /**
   * What Familiars spent in the last `days` days, by the day in the
   * workspace's time zone (by the hour for one day), split by Familiar,
   * kind and model, with lifetime totals.
   */
  summary(days: number): Promise<UsageSummary>
  /** Calls before entry `before`, or the newest, newest first. */
  requests(query?: { before?: EntryId; limit?: number }): Promise<UsagePage>
  /** How many calls of `kind` the current Familiars made from `since` on. */
  count(kind: RequestKind, since: number): Promise<number>
}

/** The most a page of requests may hold, and how many by default. */
export const REQUEST_PAGE = { max: 200, default: 50 }

/** Positive whole days, at most a year. */
export const checkDays = (days: number) =>
  Number.isInteger(days) && days >= 1 && days <= 366

const sum = (tokens: Iterable<Tokens>) => {
  let total = NO_TOKENS
  for (const each of tokens) {
    total = addTokens(total, each)
  }
  return total
}

/** Nothing below zero: totals and entries can differ by rounding. */
const atLeastZero = (tokens: Tokens): Tokens =>
  Object.fromEntries(
    Object.entries(tokens).map(([field, value]) => [field, Math.max(0, value)]),
  ) as Tokens

/**
 * Usage for a workspace over `harness`. It keeps each current Familiar
 * conversation's projection (see ledger.ts); this is its one writer.
 */
export function createUsage(
  harness: Harness,
  options: { timeZone: string; now: () => number },
): UsageApi {
  const context = BACKGROUND_CONTEXT
  const projections = new Map<ConversationId, Projection>()

  /**
   * Every current Familiar conversation with its projection brought up to
   * date. Each value stored is a whole fold, set in one step, so reads that
   * overlap never need to wait for each other: the later one to finish may
   * store the shorter fold, and the next read folds on from there.
   */
  const current = async () => {
    const sources = sourcesOf(await harness.snapshot(Familiars, context))
    const listed = new Set(sources.map(({ conversation }) => conversation))
    for (const conversation of projections.keys()) {
      if (!listed.has(conversation)) {
        projections.delete(conversation)
      }
    }
    const read: { source: Source; projection: Projection }[] = []
    // One at a time: a cold read folds whole histories.
    for (const source of sources) {
      const projection = await refresh(
        harness,
        source,
        projections.get(source.conversation) ?? EMPTY,
        context,
      )
      projections.set(source.conversation, projection)
      read.push({ source, projection })
    }
    return read
  }

  const lifetime = async (
    read: { source: Source; projection: Projection }[],
  ): Promise<LifetimeUsage> => {
    const pi = await harness.usage(context)
    const recorded: Tokens[] = []
    const compaction: Tokens[] = []
    let since: number | undefined
    for (const { source, projection } of read) {
      const ledger = await harness.snapshot(
        UsageDoc,
        source.conversation,
        context,
      )
      const totals = sum(Object.values(ledger?.models ?? {}).map(tokensOf))
      const entries = projection.requests.filter(
        ({ kind }) => !RECORDED_KINDS.has(kind),
      )
      compaction.push(atLeastZero(addTokens(totals, sum(entries), -1)))
      recorded.push(
        ...projection.requests.filter(({ kind }) => RECORDED_KINDS.has(kind)),
      )
      const first = projection.requests[0]?.at
      if (first !== undefined && (since === undefined || first < since)) {
        since = first
      }
    }
    return {
      spend: sum([
        ...Object.values(pi.models).map(tokensOf),
        ...Object.values(pi.tools).map(tokensOf),
        ...recorded,
      ]),
      compaction: sum(compaction),
      ...(since !== undefined && { since }),
    }
  }

  return {
    summary: async (days) => {
      if (!checkDays(days)) {
        throw new RangeError('days must be a whole number from 1 to 366.')
      }
      const read = await current()
      const spans = spansOf(days, options.now(), options.timeZone)
      return {
        days,
        ...summarize(
          read.flatMap(({ projection }) => projection.requests),
          spans,
        ),
        lifetime: await lifetime(read),
      }
    },
    requests: async ({ before, limit = REQUEST_PAGE.default } = {}) => {
      const size = Math.min(Math.max(1, Math.floor(limit)), REQUEST_PAGE.max)
      const older = (await current())
        .flatMap(({ projection }) => projection.requests)
        .filter(({ entry }) => before === undefined || entry < before)
        // Entry IDs grow in the order entries are written, in every conversation.
        .sort((a, b) => b.entry - a.entry)
      const requests = older.slice(0, size)
      return {
        requests,
        ...(older.length > size && { next: requests.at(-1)!.entry }),
      }
    },
    // Calls, not requests: a set-up's requests count once, by their call.
    count: async (kind, since) =>
      new Set(
        (await current())
          .flatMap(({ projection }) => projection.requests)
          .filter((request) => request.kind === kind && request.at >= since)
          .map(({ call, entry }) => call ?? entry),
      ).size,
  }
}
