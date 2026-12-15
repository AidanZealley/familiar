import type { Message, TextContent } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import type { RoomRegistry } from '../rooms/rooms.ts'
import { localDay, localMinute } from '../time.ts'
import { datesIn, type DateRange } from './dates.ts'
import { placeOf, REPLIED, repliesOf, type Exchange } from './exchanges.ts'
import { hasTerms, TERMS } from './search.ts'
import type { Hit, MemoryView, SearchOptions } from './view.ts'

/**
 * What search finds, as the model is shown it: evidence with its date, who
 * said it and where, in time order. Automatic recall delivers it with each
 * room message, as the input's last part; the `recall` tool returns it.
 */

/** How automatic recall's note, its input's last part, starts. */
export const RECALL_HEADING = 'Recalled from memory for this message'

const isRecall = (part: { type: string }) =>
  part.type === 'text' && (part as TextContent).text.startsWith(RECALL_HEADING)

/** The recall note `message` carries, or null. */
export const recallIn = (message: Message) =>
  message.role === 'user' && Array.isArray(message.content)
    ? ((message.content.find(isRecall) as TextContent | undefined)?.text ??
      null)
    : null

/** `message` without its recall note. */
export const withoutRecall = (message: Message): Message =>
  recallIn(message) === null
    ? message
    : ({
        ...message,
        content: (message.content as { type: string }[]).filter(
          (part) => !isRecall(part),
        ),
      } as Message)

/**
 * How much evidence each shows, best first: automatic recall, and the
 * `recall` tool. Enough that a question which counts, orders or compares
 * can see every piece, and each exchange long enough to read in context.
 * Automatic recall keeps its notes apart, so long exchanges that match more
 * words never crowd out the notes they were distilled into.
 */
export const RECALL = {
  notes: { limit: 8, tokens: 1_500 },
  exchanges: { limit: 40, tokens: 10_000 },
}
export const RECALL_TOOL = { limit: 40, tokens: 10_000 }

/** About this many characters of an exchange are shown. */
const EXCERPT = 600
/** Of those, at most this many are the input's, so the replies' match fits too. */
const INPUT = 450

/** Around the first word of `text` that search would match to a word of `query`. */
export function excerpt(text: string, query: string, length = EXCERPT) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= length) {
    return flat
  }
  const terms = new Set(termsOf(query))
  const at =
    [...flat.matchAll(WORD)].find(([word]) =>
      terms.has(TERMS.processTerm(word) ?? ''),
    )?.index ?? 0
  const start = Math.max(0, at - length / 3)
  const end = Math.min(flat.length, start + length)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

/**
 * `exchange` in brief: its input first, since replies run long and what was
 * said to the Familiar is what it most needs back, then the replies around
 * their first match, on a line of their own that says whose they are.
 */
export function exchangeExcerpt(exchange: Exchange, query: string) {
  const { input, text } = exchange
  const said = excerpt(input, query, text.length <= EXCERPT ? EXCERPT : INPUT)
  const replies = excerpt(repliesOf(exchange), query, EXCERPT - said.length)
  return replies ? `${said}\n  ${REPLIED}${replies}` : said
}

const WORD = /[\p{L}\p{N}]+/gu

const termsOf = (text: string) =>
  [...text.matchAll(WORD)].flatMap(([word]) => TERMS.processTerm(word) ?? [])

/** How much of an input is shown when only its day made it evidence. */
const BRIEF = 200

/**
 * One item of evidence, as the model reads it. A brief one, found by its day
 * alone, shows only the start of what was said.
 */
export function describeHit(
  hit: Hit,
  query: string,
  rooms: Readonly<RoomRegistry>,
  timeZone: string,
  brief = false,
) {
  if (hit.kind === 'exchange') {
    const { exchange, lines } = hit
    const who = exchange.author ? `${exchange.author.name} in ` : ''
    const said = brief
      ? excerpt(exchange.input, '', BRIEF)
      : exchangeExcerpt(exchange, query)
    return [
      `${exchange.id}, ${localMinute(exchange.at, timeZone)}, ${who}${placeOf(rooms, exchange.room)}: ${said}`,
      ...lines.map((line) => `  Journal, on ${line.on}: ${line.text}`),
    ].join('\n')
  }
  const { note, subject } = hit
  const said =
    subject.person === note.saidBy.id
      ? `first-hand from ${note.saidBy.name}`
      : `said by ${note.saidBy.name}`
  return `${note.id}, about ${subject.name} (${subject.id}), since ${note.since}, ${said} in ${placeOf(rooms, note.room)}: ${note.text}`
}

const dayOf = (hit: Hit, timeZone: string) =>
  hit.kind === 'exchange' ? localDay(hit.exchange.at, timeZone) : hit.note.since

/** As many of `hits`, best first, as `budget` allows; those in `brief` shown briefly. */
function within(
  hits: readonly Hit[],
  query: string,
  rooms: Readonly<RoomRegistry>,
  timeZone: string,
  { limit, tokens }: { limit: number; tokens: number },
  brief: ReadonlySet<Hit> = new Set(),
) {
  const kept: { hit: Hit; text: string }[] = []
  let left = tokens
  let full = 0
  for (const hit of hits) {
    // Brief items count only against the tokens.
    if (!brief.has(hit) && ++full > limit) {
      break
    }
    const text = describeHit(hit, query, rooms, timeZone, brief.has(hit))
    left -= estimateTextTokens(text)
    if (left < 0) {
      break
    }
    kept.push({ hit, text })
  }
  return kept
}

/** Their texts, in time order. */
const inTimeOrder = (kept: { hit: Hit; text: string }[], timeZone: string) =>
  kept
    .sort(
      (a, b) =>
        dayOf(a.hit, timeZone).localeCompare(dayOf(b.hit, timeZone)) ||
        (a.hit.kind === 'exchange' ? a.hit.exchange.at : 0) -
          (b.hit.kind === 'exchange' ? b.hit.exchange.at : 0),
    )
    .map(({ text }) => text)

const idOf = (hit: Hit) =>
  hit.kind === 'exchange' ? hit.exchange.id : hit.note.id

/** A window of days this short is read whole, not only where words match. */
const NARROW_DAYS = 7

const daysIn = ({ start, end }: DateRange) =>
  (Date.parse(end) - Date.parse(start)) / (24 * 60 * 60 * 1000) + 1

/**
 * The most scheduled runs automatic recall finds. A frequent schedule's runs
 * all match the same words, and would otherwise crowd out what people said.
 */
const SCHEDULED_RUNS = 3

/**
 * What automatic recall found for a message, best first, before any is
 * left out: notes, and exchanges compaction took out of the model's view.
 * What falls on the days the message names comes first, then the rest: a
 * date read wrongly, such as last June for next June, only costs ranking.
 * When those days are few, everything said on them comes next (`window`),
 * matching or not, since "what did I do last Saturday" rarely shares a word
 * with the answer. `onDays` places those on the days in the note's groups
 * (see `recallNote`); a note counts as on them only if it was made then,
 * since an older fact that still holds is no answer to "what did I do last
 * weekend". Past the best few scheduled runs, the rest only count in `total`.
 */
export type RecallHits = {
  query: string
  ranges: DateRange[]
  notes: Hit[]
  exchanges: Hit[]
  /** Everything that matched, for the note to say how much of it is shown. */
  total: number
  window: ReadonlySet<Hit>
  onDays: ReadonlyMap<Hit, 'matching' | 'also'>
}

/**
 * Automatic recall's hits for `query`, read from `view` as it is now. A
 * query with no words to search on, such as "Can you?", finds nothing unless
 * it names days.
 */
export function recallHits(
  view: MemoryView,
  query: string,
  now: number,
  timeZone: string,
): RecallHits {
  const ranges = datesIn(query, localDay(now, timeZone))
  if (!ranges.length && !hasTerms(query)) {
    return {
      query,
      ranges,
      notes: [],
      exchanges: [],
      total: 0,
      window: new Set(),
      onDays: new Map(),
    }
  }
  const narrow =
    ranges.length > 0 &&
    ranges.reduce((days, range) => days + daysIn(range), 0) <= NARROW_DAYS
  const before = view.viewStart()
  const seen = new Set<string>()
  const unseen = (hits: Hit[]) =>
    hits.filter((hit) => !seen.has(idOf(hit)) && seen.add(idOf(hit)))
  const onDays = new Map<Hit, 'matching' | 'also'>()
  const madeOnDays = (hit: Hit) =>
    hit.kind === 'exchange' ||
    ranges.some(
      ({ start, end }) => start <= hit.note.since && hit.note.since <= end,
    )
  const ranked = (options: SearchOptions) => {
    const dated = unseen(
      ranges.length ? view.search(query, { ...options, ranges }) : [],
    )
    // Only exchanges: every note made before the days covers them.
    const window = unseen(
      narrow && options.kind === 'exchange'
        ? view.search('', { ...options, ranges })
        : [],
    )
    for (const hit of dated.filter(madeOnDays)) {
      onDays.set(hit, 'matching')
    }
    for (const hit of window) {
      onDays.set(hit, 'also')
    }
    return {
      hits: [...dated, ...window, ...unseen(view.search(query, options))],
      window,
    }
  }
  const notes = ranked({ now, kind: 'note' })
  // Without a compaction the whole chat is in view: only notes can add anything.
  const exchanges =
    before === undefined
      ? { hits: [], window: [] }
      : ranked({ now, kind: 'exchange', before })
  let runs = 0
  return {
    query,
    ranges,
    notes: notes.hits,
    exchanges: exchanges.hits.filter(
      (hit) =>
        hit.kind !== 'exchange' ||
        !hit.exchange.scheduled ||
        ++runs <= SCHEDULED_RUNS,
    ),
    total: notes.hits.length + exchanges.hits.length,
    window: new Set(exchanges.window),
    onDays,
  }
}

/**
 * Automatic recall's note of `found`, or null when nothing matched: the
 * best notes and exchanges, each within its own budget, and of the
 * exchanges only those in `keep`, if given. The note shows them in three
 * groups: what matches the message on the days it names, what else was
 * said on them, and the rest. Days contain a lot, so the few that match
 * come apart from what merely happened then.
 */
export function noteOf(
  found: RecallHits,
  rooms: Readonly<RoomRegistry>,
  timeZone: string,
  keep?: ReadonlySet<Hit>,
) {
  const { query, ranges, notes, window, onDays } = found
  const exchanges = keep
    ? found.exchanges.filter((hit) => keep.has(hit))
    : found.exchanges
  const kept = [
    ...within(notes, query, rooms, timeZone, RECALL.notes),
    ...within(exchanges, query, rooms, timeZone, RECALL.exchanges, window),
  ]
  if (!kept.length) {
    return null
  }
  const heading = `${RECALL_HEADING}: ${shown(kept.length, found.total)}, oldest first; use them only if relevant.`
  const group = (place: 'matching' | 'also' | undefined) =>
    inTimeOrder(
      kept.filter(({ hit }) => onDays.get(hit) === place),
      timeZone,
    )
  const matching = group('matching')
  const also = group('also')
  if (!matching.length && !also.length) {
    return `${heading}\n${inTimeOrder(kept, timeZone).join('\n')}`
  }
  const days = ranges.map(dayRange).join(', ')
  const rest = group(undefined)
  return [
    heading,
    ...(matching.length
      ? [
          `On or near the days the message names (${days}), matching it:`,
          ...matching,
        ]
      : []),
    ...(also.length
      ? [
          matching.length
            ? 'Also said on those days:'
            : `Said on or near the days the message names (${days}):`,
          ...also,
        ]
      : []),
    ...(rest.length ? ['Other matches:', ...rest] : []),
  ].join('\n')
}

/** Automatic recall's note for `query`, with nothing left out. */
export const recallNote = (
  view: MemoryView,
  query: string,
  now: number,
  rooms: Readonly<RoomRegistry>,
  timeZone: string,
) => noteOf(recallHits(view, query, now, timeZone), rooms, timeZone)

/** How the note's group lines above start; every other line is part of an item. */
const GROUP =
  /^(?:On or near the days|Said on or near the days|Also said on those days:|Other matches:)/

/** How an item's first line starts: its exchange or note ID. */
const ITEM = /^[xn]\d+, /

/**
 * A note as its heading and lines: group lines, and items, each its first
 * line with the lines that follow it, such as its journal lines.
 */
function linesOf(note: string) {
  const [heading, ...rest] = note.split('\n')
  const lines: { group?: string; item?: string }[] = []
  for (const line of rest) {
    const last = lines.at(-1)
    if (GROUP.test(line)) {
      lines.push({ group: line })
    } else if (ITEM.test(line) || last?.item === undefined) {
      lines.push({ item: line })
    } else {
      last.item += `\n${line}`
    }
  }
  return { heading: heading!, lines }
}

/**
 * `messages`, as a request sends them, with each recall note's items that
 * an earlier note in them already shows word for word left out, or
 * undefined if none are. A note left with nothing disappears. Each note is
 * stored whole; this runs for every request, after any compaction, so an
 * item is left out only while the note showing it is in the request. A
 * note's result depends only on the notes before it, so each request still
 * extends the last byte for byte.
 */
export function withoutRepeats(messages: readonly Message[]) {
  const shown = new Set<string>()
  let changed = false
  const result = messages.map((message) => {
    const note = recallIn(message)
    if (note === null) {
      return message
    }
    const { heading, lines } = linesOf(note)
    const kept = lines.filter(
      ({ item }) => item === undefined || !shown.has(item),
    )
    const repeats = lines.length - kept.length
    for (const { item } of lines) {
      if (item !== undefined) {
        shown.add(item)
      }
    }
    if (!repeats) {
      return message
    }
    changed = true
    // A group line stays only with an item under it.
    const text = kept
      .filter(
        ({ group }, i) =>
          group === undefined || kept[i + 1]?.item !== undefined,
      )
      .map(({ group, item }) => group ?? item)
    if (!text.length) {
      return withoutRecall(message)
    }
    return {
      ...message,
      content: (message.content as { type: string }[]).map((part) =>
        isRecall(part)
          ? {
              type: 'text',
              text: [
                `${heading} ${repeats} of them ${repeats === 1 ? 'is' : 'are'} already in earlier recall notes above, so not repeated here.`,
                ...text,
              ].join('\n'),
            }
          : part,
      ),
    } as Message
  })
  return changed ? result : undefined
}

/** `2023-03-18`, or `2023-03-18 to 2023-03-19`. */
const dayRange = ({ start, end }: DateRange) =>
  start === end ? start : `${start} to ${end}`

/** How many of the matches are shown, so a partial list is never taken for all of them. */
const shown = (kept: number, total: number) =>
  kept === total
    ? `all ${total} match${total === 1 ? '' : 'es'}`
    : `the best ${kept} of ${total} matches, so not all of them`

/** The `recall` tool's answer: the best matches, within `from` to `to` if given. */
export function recallText(
  view: MemoryView,
  { query, from, to }: { query: string; from?: string; to?: string },
  now: number,
  rooms: Readonly<RoomRegistry>,
  timeZone: string,
) {
  const range: DateRange | undefined =
    from || to
      ? { start: from || '0000-01-01', end: to || '9999-12-31' }
      : undefined
  const hits = view.search(query, {
    now,
    ...(range && { ranges: [range] }),
  })
  const kept = within(hits, query, rooms, timeZone, RECALL_TOOL)
  return kept.length
    ? `Showing ${shown(kept.length, hits.length)}, in time order${kept.length < hits.length ? '. For the rest, search narrower words or days' : ''}:\n${inTimeOrder(kept, timeZone).join('\n')}`
    : 'Nothing found.'
}
