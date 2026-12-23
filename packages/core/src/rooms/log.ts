import type { JsonValue } from '@earendil-works/chord/json'
import type { Message } from '@earendil-works/pi-ai'
import {
  defineDoc,
  type EntryDraft,
  type EntryId,
  type JsonObject,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import {
  formatAuthor,
  HANDOFF_KIND,
  JOB_KIND,
  MESSAGE_KIND,
  MESSAGE_LIMITS,
  MessageError,
  NOTE_KIND,
  SCHEDULED_KIND,
  textOf,
  type Addressed,
  type Author,
  type ForwardedBy,
  type JobOutcome,
} from '../conversation/message.ts'
import type { FileRef } from '../files/types.ts'
import type { ImageRef } from '../images/types.ts'
import type { JobId } from '../jobs/jobs.ts'
import type { MonitorAction } from '../monitors/monitors.ts'
import { entriesOf } from '../pi/entries.ts'
import {
  Familiars,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import { knownAs, People } from '../workspace/people.ts'
import {
  closedTo,
  membersOf,
  RoomError,
  Rooms,
  type NamedRoom,
  type Room,
  type RoomId,
} from './rooms.ts'
import type { TurnTask } from './turn.ts'

/**
 * A room's log: an ownerless conversation that never runs a model. Its
 * entries are display-only (no `model`), so Pi never queues them, and
 * `post` is the only way in.
 */

/**
 * Someone a message addresses, picked by its author rather than parsed from
 * the text: the span of `@Name` in the text, and whom it names.
 */
export type Mention = {
  kind: 'familiar' | 'person'
  /** A FamiliarId as a string, or a person's host author ID. */
  id: string
  start: number
  end: number
}

/** A person's message in a room. */
export type RoomMessageData = {
  author: Author
  /** Empty when it has images or files and no words. */
  text: string
  /** The host's context for it, which Familiars see with it (see `MessageData`). */
  note?: string
  /** The Familiar that passed it on here from its own DM, if one did. */
  forwardedBy?: ForwardedBy
  /**
   * The stored images it carries. Messages posted before images were stored
   * apart have them inline, with no `id`.
   */
  images?: ImageRef[]
  /** The files it carries, which the host's store may have removed since. */
  files?: FileRef[]
  /**
   * When it was posted, in ms since the epoch, on the workspace's clock. A
   * room's entries have no model message to carry a time, as a chat's do.
   */
  at: number
  mentions?: Mention[]
  /**
   * The request it was posted by, so its sender's client knows it among
   * the room's entries. Absent before entries carried it.
   */
  requestId?: string
}

/** The entry kind a Familiar's reply is copied into a room as. */
export const REPLY_KIND = 'familiar.reply'

/**
 * How many Familiar replies in a row a room delivers since a person last
 * spoke: a reply this deep is posted but sent to no one.
 */
export const MAX_DEPTH = 50

/**
 * A Familiar's reply to one room entry: its run's answer, posted once the
 * run ends (see answer.ts), or a note that its input was stopped or failed
 * (see turn.ts).
 */
export type ReplyData = {
  familiar: FamiliarId
  /** Its name at the time. */
  name: string
  /** The room entry it answers. */
  cause: EntryId
  /**
   * `quiet` only in replies posted before Familiars chose to stay quiet by
   * posting nothing.
   */
  outcome: 'answered' | 'quiet' | 'failed' | 'stopped'
  /**
   * How many Familiar replies in a row lead to it, itself included, since a
   * person last spoke; on answered replies. One at `MAX_DEPTH` goes to no one.
   */
  depth?: number
  /** The stored images its tools meant the person to see. */
  images?: ImageRef[]
  /**
   * The files its tools attached for the person, which the host's store may
   * have removed since.
   */
  files?: FileRef[]
  /** The Familiars its text names with `@[Name]`, found as it's posted. */
  mentions?: Mention[]
  /**
   * Why a `failed` reply failed, as Pi settled its input: a reason such as
   * `model_error`, `no_model`, `turn_limit` or `restart_limit`, and its
   * detail, such as the model's error text.
   */
  failure?: { reason: string; detail?: string }
  /**
   * Its run's assistant and tool-result messages, in order, without the
   * tools' images.
   */
  messages: Message[]
  /** When it was posted, in ms since the epoch. */
  at: number
}

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/** A reply's messages for text a Familiar posts without a model run. */
export const textMessages = (text: string, at: number): Message[] => [
  {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-responses',
    provider: 'familiar',
    model: 'familiar',
    stopReason: 'stop',
    timestamp: at,
    usage: { ...NO_COST, totalTokens: 0, cost: { ...NO_COST, total: 0 } },
  },
]

/** A stored request from one Familiar to another in the same room. */
export type HandoffData = {
  from: FamiliarId
  to: FamiliarId
  /** What it asks, for the one it asks. */
  note: string
  /** How many handoffs led here: one more than its cause's, if a handoff. */
  hops: number
  /** The room entry the handing-off turn answered. */
  cause: EntryId
  /** When it was posted, in ms since the epoch. */
  at: number
}

/** How a handoff starts, as the model reads it. */
const HANDOFF_PREFIX = '[Handoff from '

/** A handoff as the model reads it: who asked, by name, then the note. */
export const formatHandoff = (from: string, note: string) =>
  `${HANDOFF_PREFIX}${formatAuthor(from)}]\n${note}`

/** `formatHandoff` read back, or undefined for text it didn't write. */
export const readHandoff = (text: string) => {
  const match = /^\[Handoff from (.*)\]\n([\s\S]*)$/.exec(text)
  return match
    ? { from: JSON.parse(match[1]) as string, note: match[2] }
    : undefined
}

/** How another Familiar's reply starts, as the model reads it. */
const RELAY_PREFIX = '[Reply from '

/** Another Familiar's reply as the model reads it: who said it, then what. */
export const formatRelay = (from: string, text: string) =>
  `${RELAY_PREFIX}${formatAuthor(from)}]\n${text}`

/** `formatRelay` read back, or undefined for text it didn't write. */
export const readRelay = (text: string) => {
  const match = /^\[Reply from (.*)\]\n([\s\S]*)$/.exec(text)
  return match
    ? { from: JSON.parse(match[1]) as string, text: match[2] }
    : undefined
}

/** A host's note to a room: context for its Familiars, which no one answers. */
export type NoteData = {
  text: string
  /** When it was posted, in ms since the epoch, on the workspace's clock. */
  at: number
  /** The request it was posted by, as a message's. */
  requestId?: string
}

/** The entry kind a person's run of a Familiar's tool is recorded as. */
export const TOOL_RUN_KIND = 'familiar.tool-run'

/**
 * A tool a person ran for a Familiar, with no model, such as from a button.
 * Shown in the room and to its Familiars on their next turn; no one replies.
 */
export type ToolRunData = {
  /** Whose tool it was. */
  familiar: FamiliarId
  /** Who ran it. */
  author: Author
  /** The tool, by its name in Pi, such as `mcp__home__HassTurnOff`. */
  tool: string
  args: JsonObject
  /** `unknown`: the workspace stopped while it ran. */
  outcome: 'done' | 'failed' | 'unknown'
  /** The tool's own text, cut short, when it failed. */
  message?: string
  /** When it finished, in ms since the epoch. */
  at: number
  /** The request that ran it, so a client knows its own. */
  requestId: string
  from?: RunOrigin
}

/**
 * Where a person ran a tool from, which shows what came of it, so a host
 * needn't list the run as well: a notice's action, by the notice's entry and
 * the action's index, or a card, by the ID of the tool call that showed it.
 */
export type RunOrigin = { notice: EntryId; action: number } | { card: string }

/** The entry kind a monitor's notice is posted as. */
export const NOTICE_KIND = 'familiar.notice'

/**
 * One of a notice's buttons: a pre-filled call of one of its Familiar's
 * tools, fixed when the monitor was written. A person runs it with
 * `tools.run`, naming the notice in `from`.
 */
export type NoticeAction = MonitorAction

/**
 * What a Familiar's monitor tells people: a snapshot, never changed once
 * posted. A run of one of its actions is a tool-run entry naming it, from
 * which a host shows the button's result. No one replies to it.
 */
export type NoticeData = {
  familiar: FamiliarId
  /** The monitor, by its ID. */
  monitor: string
  /** The occurrence it tells of; absent on a no-data notice. */
  occurrence?: string
  /** What an event's message was about, if its monitor hears every subject. */
  subject?: string
  /**
   * Only on a no-data notice: since when a resource its monitor fires on
   * has had no value. It has no occurrence and no actions.
   */
  silent?: number
  /**
   * Only on a no-data notice for several monitors: their titles. `title` is
   * then the connection they read, and `monitor` the first of them.
   */
  affects?: string[]
  title: string
  /** The Familiar's words, as written with the monitor; empty on a no-data notice. */
  text: string
  /**
   * Each signal's value when it fired, by the monitor's names for them;
   * null where unknown.
   */
  values: Record<string, JsonValue>
  picture?: ImageRef
  /** At most two. */
  actions: MonitorAction[]
  /** When it was posted, in ms since the epoch. */
  at: number
}

/** The entry kind posted when an event came again after its notice. */
export const REPEATS_KIND = 'familiar.repeats'

/**
 * How many times an event came in quick succession, told of once by the
 * notice with its `occurrence`, which hosts show the count on.
 */
export type RepeatsData = {
  familiar: FamiliarId
  /** The monitor, by its ID. */
  monitor: string
  occurrence: string
  /** Two or more: the notice's own is the first. */
  count: number
  /** When it last came, in ms since the epoch. */
  at: number
}

/** The entry kind posted when a Familiar sets up a monitor nobody asked for. */
export const WATCHING_KIND = 'familiar.watching'

/**
 * Says a Familiar now keeps an eye on something, unasked. Hosts word it and
 * may offer to stop the monitor, if it's still there.
 */
export type WatchingData = {
  familiar: FamiliarId
  /** The monitor, by its ID. */
  monitor: string
  /** What it keeps an eye on, in a few words, such as "the dehumidifier tank". */
  about: string
  /** When it was posted, in ms since the epoch. */
  at: number
}

/**
 * A background job's end, in the room it was asked for in. Its Familiar
 * answers it, telling people what came of it, unless a person stopped it.
 */
export type JobData = {
  job: JobId
  familiar: FamiliarId
  /** What the job was, in a few words. */
  title: string
  /** Who asked for it. */
  author: Author
  outcome: JobOutcome
  /** Why a `failed` job broke off, as in `ReplyData`. */
  failure?: ReplyData['failure']
  /**
   * What it wrote for its Familiar's chat, cut to `JOB_LIMITS.report`:
   * working notes rather than words for people.
   */
  text: string
  /** The stored images its tools meant the person to see. */
  images?: ImageRef[]
  /** The files its tools attached for the person, as in `ReplyData`. */
  files?: FileRef[]
  /** When it ended, in ms since the epoch. */
  at: number
}

/** What monitors post: a notice, its repeats, or that one was set up unasked. */
export type MonitorEntry =
  | { kind: typeof NOTICE_KIND; data: NoticeData }
  | { kind: typeof REPEATS_KIND; data: RepeatsData }
  | { kind: typeof WATCHING_KIND; data: WatchingData }

/** A room's record of a reminder falling due; a turn answers it like a message. */
export type RoomScheduledData = {
  familiar: FamiliarId
  scheduleId: string
  prompt: string
  /** The time it was scheduled for, in ms since the epoch. */
  due: number
  /** When it was delivered, if late. */
  late?: number
  creator?: Author
}

export type RoomEntry =
  | { kind: typeof MESSAGE_KIND; data: RoomMessageData }
  | { kind: typeof REPLY_KIND; data: ReplyData }
  | { kind: typeof SCHEDULED_KIND; data: RoomScheduledData }
  | { kind: typeof HANDOFF_KIND; data: HandoffData }
  | { kind: typeof NOTE_KIND; data: NoteData }
  | { kind: typeof TOOL_RUN_KIND; data: ToolRunData }
  | { kind: typeof JOB_KIND; data: JobData }
  | MonitorEntry

/** What a reply says, without its tool calls: what a room shows of it. */
export const replyText = (reply: ReplyData) =>
  reply.messages
    .filter((message) => message.role === 'assistant')
    .map(textOf)
    .filter(Boolean)
    .join('\n')

/** How long a preview's text may be: a line in a list, not the whole entry. */
const PREVIEW_LENGTH = 160

/** `text` on one line, cut to `PREVIEW_LENGTH`. */
const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > PREVIEW_LENGTH
    ? `${line.slice(0, PREVIEW_LENGTH - 1)}…`
    : line
}

/**
 * A room's newest entry worth showing, as a list previews it: who it's
 * from, the start of what it says, and when. A reply that stayed quiet
 * isn't worth showing, nor a schedule falling due, as its run may stay quiet;
 * a failed reply is, so a list can say the room's last turn failed.
 */
export type RoomPreview = {
  entry: EntryId
  /** When it was posted, in ms since the epoch. */
  at: number
  /** The start of what it says, on one line. */
  text: string
} & (
  | {
      kind: 'message'
      author: Author
      /** How many images it carries; its `text` is only its words, maybe none. */
      images?: number
      /** How many files it carries. */
      files?: number
    }
  | {
      kind: 'reply'
      familiar: FamiliarId
      /** Its name at the time. */
      name: string
      outcome: Exclude<ReplyData['outcome'], 'quiet'>
      /** How many files it carries. */
      files?: number
    }
  | {
      /**
       * A handoff, from `familiar`, `familiar`'s notice, or its reminder
       * falling due; `reminder` only in previews stored before they
       * stopped counting.
       */
      kind: 'handoff' | 'reminder' | 'notice'
      familiar: FamiliarId
      /** Its name at the time. */
      name: string
    }
  | { kind: 'note' }
)

/** `entry`, posted as `id`, as a list previews it; undefined if not worth showing. */
function previewOf(
  id: EntryId,
  entry: RoomEntry,
  familiars: Readonly<Record<string, FamiliarRecord>>,
): RoomPreview | undefined {
  const nameOf = (familiar: FamiliarId) => familiars[familiar]?.name ?? ''
  switch (entry.kind) {
    case MESSAGE_KIND: {
      const { author, text, images, files, at } = entry.data
      return {
        entry: id,
        at,
        text: excerpt(text),
        kind: 'message',
        author,
        ...(images?.length && { images: images.length }),
        ...(files?.length && { files: files.length }),
      }
    }
    case REPLY_KIND: {
      const { familiar, name, outcome, files, at } = entry.data
      return outcome === 'quiet'
        ? undefined
        : {
            entry: id,
            at,
            text: excerpt(replyText(entry.data)),
            kind: 'reply',
            familiar,
            name,
            outcome,
            ...(files?.length && { files: files.length }),
          }
    }
    case HANDOFF_KIND: {
      const { from, note, at } = entry.data
      return {
        entry: id,
        at,
        text: excerpt(note),
        kind: 'handoff',
        familiar: from,
        name: nameOf(from),
      }
    }
    case NOTICE_KIND: {
      const { familiar, title, text, at } = entry.data
      return {
        entry: id,
        at,
        // A no-data notice has no words of its own: as its notification says.
        text: excerpt(
          entry.data.silent !== undefined
            ? `${title}: no data`
            : `${title}: ${text}`,
        ),
        kind: 'notice',
        familiar,
        name: nameOf(familiar),
      }
    }
    // Its run's reply or failure is what's worth showing, if it has one.
    case SCHEDULED_KIND:
    case JOB_KIND:
    case TOOL_RUN_KIND:
      return undefined
    // Asides, which don't make a room unread.
    case REPEATS_KIND:
    case WATCHING_KIND:
      return undefined
    case NOTE_KIND:
      return {
        entry: id,
        at: entry.data.at,
        text: excerpt(entry.data.text),
        kind: 'note',
      }
  }
}

/**
 * How far a person has read a room: up to `entry`, by which point the room
 * had shown `count` entries. What's unread is the room's count since.
 */
export type ReadMarker = { entry: EntryId; count: number }

/**
 * What a room's log has shown: its newest entry worth showing, how many it
 * has shown, and how far each person has read it, by host author ID. One
 * value, so a list never sees a post without its author having read it.
 */
export type RoomShown = {
  last: RoomPreview
  count: number
  read: Record<string, ReadMarker>
}

/**
 * What each room's log has shown, by RoomId. Derived from each entry as
 * it's appended, in the same commit (see `noteShown`), so lists can preview
 * every room, sort them and count what's unread without reading their logs.
 */
export const Shown = defineDoc<Record<string, RoomShown>>({
  kind: 'familiar.shown',
  version: 1,
  scope: 'session',
  initial: () => ({}),
  checkpointWhen: () => true, // small: always store it whole
})

/**
 * Records `entry`, just appended to `room` as `id`, as what the room last
 * showed, in the commit that appends it. Every entry a room shows comes
 * through here, from `post`. A person has read what they wrote,
 * so their own message moves their marker to it.
 */
async function noteShown(tx: Tx, room: RoomId, id: EntryId, entry: RoomEntry) {
  const preview = previewOf(id, entry, (await tx.doc(Familiars)).familiars)
  if (!preview) {
    return
  }
  const shown = await tx.doc(Shown)
  const count = (shown[room]?.count ?? 0) + 1
  shown[room] = {
    last: preview,
    count,
    read: {
      ...shown[room]?.read,
      ...(entry.kind === MESSAGE_KIND && {
        [entry.data.author.id]: { entry: id, count },
      }),
    },
  }
}

/**
 * Marks `room` read by `person` up to entry `upTo`, the newest they've
 * seen; never back from where it was. Entries posted since still count as
 * unread, so one that arrives as they read isn't lost.
 */
export async function markRead(
  tx: Tx,
  room: RoomId,
  person: string,
  upTo: EntryId,
) {
  const shown = (await tx.doc(Shown))[room]
  const marker = shown?.read[person]
  if (!shown || (marker && upTo <= marker.entry)) {
    return
  }
  // Reads before writes: a transaction cannot read tables after writing.
  let since = 0
  if (upTo < shown.last.entry) {
    for await (const entry of entriesOf(tx, {
      conversationId: room,
      minEntryId: (upTo + 1) as EntryId,
      order: 'ascending',
    })) {
      if (previewOf(entry.id, entry as unknown as RoomEntry, {})) {
        since++
      }
    }
  }
  shown.read[person] = {
    entry: Math.min(upTo, shown.last.entry) as EntryId,
    count: shown.count - since,
  }
}

/**
 * `mentions`, if each one's span is inside `text` and starts with `@`, and
 * each Familiar it names is in `room`. Throws a MessageError otherwise.
 */
export function checkMentions(
  room: Room,
  text: string,
  mentions: readonly Mention[],
): Mention[] {
  if (!Array.isArray(mentions)) {
    throw new MessageError('Mentions must be a list.')
  }
  const members = membersOf(room).map(String)
  return mentions.map(({ kind, id, start, end }) => {
    const spanned =
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      start < end &&
      end <= text.length &&
      text[start] === '@'
    const named =
      typeof id === 'string' &&
      (kind === 'familiar'
        ? members.includes(id)
        : kind === 'person' && !!id && id.length <= MESSAGE_LIMITS.authorId)
    if (!spanned || !named) {
      throw new MessageError(
        'Each mention must span an @name in the text and name a Familiar in this room or a person.',
      )
    }
    return { kind, id, start, end }
  })
}

/** The exact tokens that name one Familiar each, for prompts and replies. */
export function mentionTokens(
  others: readonly { id: FamiliarId; name: string }[],
) {
  const tokens = new Map<string, FamiliarId | null>()
  for (const { id, name } of others) {
    if (name.trim() && !/[[\]\r\n]/u.test(name)) {
      const token = `@[${name}]`
      tokens.set(token, tokens.has(token) ? null : id)
    }
  }
  return tokens
}

/** Explicit mentions in a reply, with offsets into the original text. */
export function mentionsIn(
  text: string,
  others: readonly { id: FamiliarId; name: string }[],
): Mention[] {
  const tokens = mentionTokens(others)
  const found: Mention[] = []
  for (const { 0: token, index: start } of text.matchAll(
    /@\[[^[\]\r\n]+\]/gu,
  )) {
    const id = tokens.get(token)
    if (id != null) {
      found.push({
        kind: 'familiar',
        id: String(id),
        start,
        end: start + token.length,
      })
    }
  }
  return found
}

/**
 * Human messages reach the whole room, with a direct request for each mention.
 * Familiar replies with mentions go to those recipients only.
 */
function addressedIn(
  room: NamedRoom,
  mentions: readonly Mention[] | undefined,
  from?: FamiliarId,
): { familiar: FamiliarId; addressed: Addressed }[] {
  const others = room.familiars.filter((familiar) => familiar !== from)
  const mentioned = new Set(
    (mentions ?? [])
      .filter((mention) => mention.kind === 'familiar')
      .map((mention) => Number(mention.id) as FamiliarId)
      .filter((familiar) => others.includes(familiar)),
  )
  const targets = from !== undefined && mentioned.size ? [...mentioned] : others
  return targets.map((familiar) => ({
    familiar,
    addressed: mentioned.has(familiar) ? 'mention' : 'open',
  }))
}

/**
 * Who `entry` is delivered to, and why, decided once, as it's posted: a
 * DM's Familiar; in a named room, see addressedIn; a reminder's or job's own
 * Familiar. A reply at `MAX_DEPTH`, notes, and old handoffs go to no one.
 */
function recipients(
  room: Room,
  entry: RoomEntry,
): { familiar: FamiliarId; addressed: Addressed }[] {
  switch (entry.kind) {
    case NOTE_KIND:
    case HANDOFF_KIND:
    case TOOL_RUN_KIND:
    case NOTICE_KIND:
    case REPEATS_KIND:
    case WATCHING_KIND:
      return []
    case SCHEDULED_KIND:
      return [{ familiar: entry.data.familiar, addressed: 'schedule' }]
    // Whoever stopped it needn't be told.
    case JOB_KIND:
      return entry.data.outcome === 'stopped'
        ? []
        : [{ familiar: entry.data.familiar, addressed: 'job' }]
    case REPLY_KIND: {
      const { familiar, outcome, depth = MAX_DEPTH, mentions } = entry.data
      return room.kind === 'dm' || outcome !== 'answered' || depth >= MAX_DEPTH
        ? []
        : addressedIn(room, mentions, familiar)
    }
  }
  return room.kind === 'dm'
    ? [{ familiar: room.familiar, addressed: 'dm' }]
    : addressedIn(room, entry.data.mentions)
}

/**
 * What a turn task is given: whom to deliver which room entry to, and why.
 */
export type TurnInput = {
  room: RoomId
  familiar: FamiliarId
  cause: EntryId
  addressed: Addressed
  /**
   * The failed reply this turn tries again, if it does (see `retryTurn`):
   * its input is a new one, as the failed turn's is settled.
   */
  retries?: EntryId
}

/**
 * A turn's result: the answer in its Familiar's chat, once its input is
 * answered; null if it wasn't. The room has the reply once the run ends.
 */
export type TurnResult = { answer: EntryId | null; input?: EntryId }

/** An entry to post, with the request that caused it: a retry finds it by this. */
export type Posting = { entry: RoomEntry; requestId: string }

/**
 * Posts `entry` to `room`'s log, with `requestId` saying what caused it,
 * and creates the turns it causes, all in the commit `tx`: a message and
 * the work it causes are stored together or not at all. A retry finds the
 * entry already posted and creates nothing. Throws a MessageError for
 * mentions `checkMentions` refuses, and a RoomError for no room, or for
 * anything new in a room `closedTo` closes.
 */
export async function post(
  tx: Tx,
  turn: TurnTask,
  room: RoomId,
  entry: RoomEntry,
  requestId: string,
) {
  const [posted] = await postAll(tx, turn, room, [{ entry, requestId }])
  return posted
}

/**
 * Posts each of `postings` to `room`'s log in order, as `post` does one, in
 * the same commit `tx`.
 */
export async function postAll(
  tx: Tx,
  turn: TurnTask,
  room: RoomId,
  postings: readonly Posting[],
): Promise<{ entry: EntryId; turns: TaskId<TurnResult>[] }[]> {
  // Reads before writes: a transaction cannot read tables after writing.
  const posted: (EntryId | undefined)[] = []
  for (const { requestId } of postings) {
    posted.push((await tx.submissionByRequest(room, requestId))?.entry)
  }
  const fresh = postings.filter((_, index) => posted[index] === undefined)
  if (!fresh.length) {
    return posted.map((entry) => ({ entry: entry!, turns: [] }))
  }
  const record = (await tx.doc(Rooms)).rooms[room]
  if (!record) {
    throw new RoomError(`No room ${room}.`)
  }
  // A turn, tool run or job that was under way still files its record, and a
  // notice its count, which go no further.
  const closed = await closedTo(tx, record)
  if (
    closed &&
    fresh.some(
      ({ entry }) =>
        entry.kind !== REPLY_KIND &&
        entry.kind !== TOOL_RUN_KIND &&
        entry.kind !== REPEATS_KIND &&
        entry.kind !== JOB_KIND,
    )
  ) {
    throw new RoomError(closed)
  }
  for (const { entry } of fresh) {
    if (entry.kind === MESSAGE_KIND || entry.kind === TOOL_RUN_KIND) {
      // Signed with the name the person chose, if they have.
      entry.data.author = knownAs(await tx.doc(People), entry.data.author)
    }
    if (entry.kind === MESSAGE_KIND) {
      if (entry.data.mentions) {
        entry.data.mentions = checkMentions(
          record,
          entry.data.text,
          entry.data.mentions,
        )
      }
    }
  }
  const results = []
  for (const [index, { entry, requestId }] of postings.entries()) {
    const already = posted[index]
    if (already !== undefined) {
      results.push({ entry: already, turns: [] })
      continue
    }
    results.push(
      await appendPosting(
        tx,
        turn,
        room,
        { entry, requestId },
        closed ? [] : recipients(record, entry),
      ),
    )
  }
  return results
}

/** Appends a fresh posting after the caller checks the room and request. */
export async function appendPosting(
  tx: Tx,
  turn: TurnTask,
  room: RoomId,
  { entry, requestId }: Posting,
  targets: readonly { familiar: FamiliarId; addressed: Addressed }[],
) {
  // Raw admission: a room never runs, so admitting a write is appending it.
  const submission = await tx.createSubmission({
    type: 'write',
    conversationId: room,
    requestId,
    status: 'queued',
  })
  // A reply's messages are JSON as stored in the chat; Pi's types don't say so.
  const appended = await tx.appendEntry(room, entry as EntryDraft)
  tx.placeSubmission(submission.id, appended.id)
  await noteShown(tx, room, appended.id, entry)

  const turns: TaskId<TurnResult>[] = []
  for (const { familiar, addressed } of targets) {
    turns.push(
      await startTurn(tx, turn, {
        room,
        familiar,
        cause: appended.id,
        addressed,
      }),
    )
  }
  return { entry: appended.id, turns }
}

/** Creates a turn task in `room`. Background: a room's Stop aborts it, and nothing waits for a room. */
const startTurn = (tx: Tx, turn: TurnTask, input: TurnInput) =>
  tx.createTask(turn, input, {
    ownership: { kind: 'conversation' },
    conversationId: input.room,
    background: true,
  })

/**
 * Starts a failed reply's turn again, in the commit `tx`: the same Familiar
 * answers the same entry, addressed as it would be now, and its new reply
 * follows in the log. Starts nothing once a newer reply from it to the
 * entry follows; a second ask while the first runs delivers the same input,
 * as both turns' requests are keyed by the failed reply. Throws a RoomError for anything but a failed reply in
 * `room`, for a Familiar no longer in it, and for a room `closedTo` closes.
 */
export async function retryTurn(
  tx: Tx,
  turn: TurnTask,
  room: RoomId,
  reply: EntryId,
  canDeliver: (kind: string) => boolean,
) {
  // Reads before writes: a transaction cannot read tables after writing.
  const record = (await tx.doc(Rooms)).rooms[room]
  const failed = await tx.entry(reply)
  const data =
    failed?.conversationId === room && failed.kind === REPLY_KIND
      ? (failed.data as unknown as ReplyData)
      : undefined
  if (!record || data?.outcome !== 'failed') {
    throw new RoomError('Only a failed reply can be tried again.')
  }
  const { familiar, cause } = data
  const closed = await closedTo(tx, record)
  if (closed) {
    throw new RoomError(closed)
  }
  const name = (await tx.doc(Familiars)).familiars[familiar]?.name
  if (name === undefined || !membersOf(record).includes(familiar)) {
    throw new RoomError('That Familiar is no longer in this room.')
  }
  if (await answeredSince(tx, room, reply, familiar, cause)) {
    return
  }
  const entry = await tx.entry(cause)
  if (!entry || !canDeliver(entry.kind)) {
    throw new RoomError('The original room entry can no longer be retried.')
  }
  const addressed =
    recipients(record, entry as unknown as RoomEntry).find(
      (each) => each.familiar === familiar,
    )?.addressed ?? 'mention'
  await startTurn(tx, turn, {
    room,
    familiar,
    cause,
    addressed,
    retries: reply,
  })
}

/** Whether `familiar` has replied to `cause` in `room` after the entry `since`. */
async function answeredSince(
  tx: Tx,
  room: RoomId,
  since: EntryId,
  familiar: FamiliarId,
  cause: EntryId,
) {
  for await (const entry of entriesOf(tx, {
    conversationId: room,
    minEntryId: (since + 1) as EntryId,
    order: 'ascending',
  })) {
    const data = entry.data as ReplyData | undefined
    if (
      entry.kind === REPLY_KIND &&
      data?.familiar === familiar &&
      data.cause === cause
    ) {
      return true
    }
  }
  return false
}
