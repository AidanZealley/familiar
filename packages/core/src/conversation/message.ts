import type { Message } from '@earendil-works/pi-ai'
import type {
  ConversationId,
  EntryId,
  EntryRecord,
  GenerationCheckpoint,
  TaskId,
  Tx,
} from '@earendil-works/pi-durable'
import { FILE_LIMITS, type FileId, type FileRef } from '../files/types.ts'
import { IMAGE_LIMITS, isImageId, type ImageId } from '../images/types.ts'
import { entriesOf } from '../pi/entries.ts'

/** The entry kind people's messages are stored as. */
export const MESSAGE_KIND = 'familiar.message'

/** A completed background MCP invocation, delivered as its own follow-up. */
export const MCP_COMPLETION_KIND = 'familiar.mcp-completion'

export type McpCompletionData = InRoom & { author?: Author }

/** Host-owned identity with a display name captured at send time. */
export type Author = {
  /** Stable host-owned identity, unchanged across devices and renames. */
  id: string
  /** Display name when this message was sent. */
  name: string
}

/**
 * A person's message as stored, without parsing the model's copy. `images`
 * counts what it carried: the model's copy has the images themselves, and a
 * line for each of its `files`. `note` is the host's context for it, such as
 * how it was sent, which Familiars see with it but the person didn't say.
 */
export type MessageData = {
  author: Author
  text: string
  note?: string
  images?: number
  files?: FileRef[]
} & InRoom

/**
 * How a room input addresses this Familiar.
 */
export type Addressed = 'dm' | 'mention' | 'open' | 'handoff' | 'schedule'

/**
 * Where a Familiar was shown an input: the room it came from, the room entry
 * it answers, what the Familiar was shown from that room with it (see
 * rooms/turn.ts), and why it has the turn. Absent for a reminder delivered
 * straight to its chat (see schedules/task.ts).
 */
export type InRoom = {
  room?: ConversationId
  entry?: EntryId
  context?: string
  addressed?: Addressed
}

/**
 * Bounds on what a message may carry, enforced by `admitMessage` for every
 * caller, HTTP or not. Text is in UTF-16 code units, as JavaScript counts.
 */
export const MESSAGE_LIMITS = {
  /**
   * An input-size policy, not a token budget: room for anything a person
   * would paste, while keeping what one message stores bounded. Longer
   * messages are refused, not cut.
   */
  text: 128_000,
  /** A host's note on a message: a line or two of context, not a document. */
  note: 1_000,
  requestId: 128,
  authorId: 256,
  authorName: 128,
  fileId: 128,
} as const

/**
 * `images` as a message names them: at most `IMAGE_LIMITS.count` image IDs.
 * Throws a MessageError otherwise. `post` checks each is stored.
 */
function admitImages(images: unknown): ImageId[] {
  if (
    !Array.isArray(images) ||
    images.length > IMAGE_LIMITS.count ||
    !images.every(isImageId)
  ) {
    throw new MessageError(
      `A message may carry at most ${IMAGE_LIMITS.count} images, by image ID.`,
    )
  }
  return images
}

/**
 * `text` with how many images came with it, as the model reads a message it
 * isn't shown the images of: in catch-up, and as memory files it. Model-facing
 * only; hosts get the count as data and word it themselves.
 */
export function withImages(text: string, images = 0) {
  if (!images) {
    return text
  }
  const marker = `[${images} image${images === 1 ? '' : 's'}]`
  return text ? `${text} ${marker}` : marker
}

/**
 * `files` as a message names them: at most `FILE_LIMITS.count` file IDs.
 * Throws a MessageError otherwise. `post` checks each is kept.
 */
function admitFiles(files: unknown): FileId[] {
  if (
    !Array.isArray(files) ||
    files.length > FILE_LIMITS.count ||
    !files.every((id) => bounded(id, MESSAGE_LIMITS.fileId))
  ) {
    throw new MessageError(
      `A message may carry at most ${FILE_LIMITS.count} files, by file ID.`,
    )
  }
  return files
}

const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${Math.round(bytes / 1024 / 1024)} MB`

/**
 * `text` with a line for each file that came with it, as a Familiar reads
 * it, with the ID a tool takes it by.
 */
export const withFiles = (text: string, files: readonly FileRef[] = []) =>
  [
    ...(text ? [text] : []),
    ...files.map(
      ({ id, name, size }) =>
        `[File ${formatAuthor(name)}, ${sizeOf(size)}, id ${id}]`,
    ),
  ].join('\n')

/** `text` with its files' names, as memory keeps it: their IDs don't last. */
const withFileNames = (text: string, files: readonly FileRef[] = []) =>
  [text, ...files.map(({ name }) => `[file ${formatAuthor(name)}]`)]
    .filter(Boolean)
    .join(' ')

/** A message the admission rules refuse; nothing was sent. */
export class MessageError extends TypeError {}

const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= limit

/** Reject malformed host identities rather than admitting an unattributed message. */
export function authorSnapshot(author: Author): Author {
  if (
    !bounded(author?.id, MESSAGE_LIMITS.authorId) ||
    !bounded(author.name, MESSAGE_LIMITS.authorName)
  ) {
    throw new MessageError(
      `An author requires a non-empty id and name, of at most ${MESSAGE_LIMITS.authorId} and ${MESSAGE_LIMITS.authorName} characters.`,
    )
  }
  return { id: author.id, name: author.name }
}

/**
 * The conversation's request ID for a person's message. A caller's ID is only
 * unique to its author, so it is namespaced by the author's stable ID: two
 * people can't collide, a retry by the same author is still admitted once,
 * and no caller can name Familiar's own submissions, which use other
 * prefixes, such as a schedule's `schedule:`. JSON keeps the pair unambiguous
 * whatever either contains.
 */
const personRequestId = (author: Author, requestId: string) =>
  `person:${JSON.stringify([author.id, requestId])}`

/**
 * Checks the words and request ID every message and note carries, and returns
 * them. Throws a MessageError for `what` they don't fit. `empty` allows no
 * words, as for a message of images or files alone.
 */
function admitText(
  what: string,
  { text, requestId }: { text: string; requestId: string },
  empty = false,
) {
  const words =
    empty && typeof text === 'string' && !text.trim()
      ? ''
      : bounded(text, MESSAGE_LIMITS.text)
        ? text
        : undefined
  if (words === undefined) {
    throw new MessageError(
      `${what} needs text, of at most ${MESSAGE_LIMITS.text} characters.`,
    )
  }
  if (
    typeof requestId !== 'string' ||
    !requestId ||
    requestId.length > MESSAGE_LIMITS.requestId
  ) {
    throw new MessageError(
      `${what} needs a requestId of at most ${MESSAGE_LIMITS.requestId} characters.`,
    )
  }
  return { text: words, requestId }
}

/**
 * The single admission check for a person's message: a valid author, words
 * within bounds, images and files as `admitImages` and `admitFiles` allow,
 * and a bounded request ID. Words may be left out only when it has either.
 * Throws a MessageError otherwise.
 */
export function admitMessage(message: {
  author: Author
  text: string
  note?: string
  requestId: string
  images?: readonly ImageId[]
  files?: readonly FileId[]
}) {
  const author = authorSnapshot(message.author)
  if (
    message.note !== undefined &&
    !bounded(message.note, MESSAGE_LIMITS.note)
  ) {
    throw new MessageError(
      `A message's note needs text, of at most ${MESSAGE_LIMITS.note} characters.`,
    )
  }
  const images = message.images === undefined ? [] : admitImages(message.images)
  const files = message.files === undefined ? [] : admitFiles(message.files)
  const { text, requestId } = admitText(
    'A message',
    message,
    images.length + files.length > 0,
  )
  return {
    author,
    text,
    ...(message.note !== undefined && { note: message.note }),
    ...(images.length && { images }),
    ...(files.length && { files }),
    requestId: personRequestId(author, requestId),
  }
}

/**
 * The admission check for a host's note to a room: the same bounds as a
 * message, with no author. The request ID is namespaced as a person's is, so
 * no note's retry can collide with a message or Familiar's own submission.
 */
export function admitNote(note: { text: string; requestId: string }) {
  const { text, requestId } = admitText('A note', note)
  return { text, requestId: `note:${JSON.stringify(requestId)}` }
}

/**
 * An author, or just a name, as JSON that stays on one line even when a host
 * supplies control characters.
 */
export const formatAuthor = (author: Author | string) =>
  JSON.stringify(author).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

/**
 * What the model sees for a person's message: a first line naming the author,
 * a line with the host's note if it has one, then their words unchanged. The
 * author and note are JSON strings, with Unicode line breaks escaped too, so
 * neither can end its line or the quotes early.
 */
export const formatMessage = ({
  author,
  text,
  note,
}: Pick<MessageData, 'author' | 'text' | 'note'>) =>
  `[Message from ${formatAuthor(author)}]\n${
    note === undefined ? '' : `[Note: ${formatAuthor(note)}]\n`
  }${text}`

/** `formatMessage` read back, or undefined for text it didn't write. */
export const readMessage = (
  text: string,
): Pick<MessageData, 'author' | 'text' | 'note'> | undefined => {
  const match = /^\[Message from (.*)\]\n(?:\[Note: (.*)\]\n)?([\s\S]*)$/.exec(
    text,
  )
  return match
    ? {
        author: JSON.parse(match[1]) as Author,
        ...(match[2] !== undefined && {
          note: JSON.parse(match[2]) as string,
        }),
        text: match[3],
      }
    : undefined
}

/**
 * The input a generation request answers, read from its entry so the words
 * are exactly as sent, without the room's context or the model copy's
 * header. Undefined outside a request, or for an input `saidBy` doesn't
 * read, such as memory's.
 */
export async function answeredInput(tx: Tx, taskId: TaskId) {
  const task = await tx.task(taskId)
  const checkpoint = task?.state.checkpoint as GenerationCheckpoint | undefined

  if (!task || checkpoint?.phase !== 'request') {
    return undefined
  }

  // Where the request's view starts, once a compaction's summary says so.
  let head: EntryId | undefined

  // Newest first, from the last entry the request includes.
  for await (const entry of entriesOf(tx, {
    conversationId: task.conversationId,
    maxEntryId: checkpoint.cutoff,
  })) {
    // A summary is stored after the entries it kept, but the model reads it
    // first, and nothing before those.
    if (entry.head) {
      head ??= entry.head
      continue
    }

    if (head !== undefined && entry.id < head) {
      return undefined
    }

    if (entry.model?.some((message) => message.role === 'user')) {
      const said = saidBy(entry)
      return said?.role === 'assistant' ? undefined : said
    }
  }

  return undefined
}

/**
 * The entry kind for stored handoffs in room logs and Familiar chats.
 */
export const HANDOFF_KIND = 'familiar.handoff'

/**
 * The entry kind another Familiar's reply in a room is placed as in the chat
 * of a Familiar it's delivered to (see rooms/turn.ts).
 */
export const RELAY_KIND = 'familiar.relay'

/**
 * A Familiar's reply as placed in another's chat: who said it, by ID and by
 * name then, and what it said.
 */
export type RelayData = InRoom & {
  familiar: ConversationId
  name: string
  text: string
}

/**
 * The entry kind a host's note to a room is posted as: context for the
 * Familiars in it, which causes no turn (see rooms/log.ts).
 */
export const NOTE_KIND = 'familiar.note'

/** The entry kind a schedule's prompt is submitted as when it falls due. */
export const SCHEDULED_KIND = 'familiar.scheduled'

export type ScheduledData = InRoom & {
  scheduleId: string
  creator?: Author
  prompt: string
  /** The time it was scheduled for, in ms since the epoch. */
  due: number
}

/**
 * A stored handoff names the Familiar who made it and what they asked.
 */
export type HandedOnData = InRoom & {
  from: ConversationId
  name: string
  note: string
}

/** The text of a model message, without its images, thinking or tool calls. */
export const textOf = (message: Message) => {
  if (typeof message.content === 'string') {
    return message.content
  }

  // flatMap rather than filter, so TypeScript knows each part is text.
  return message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
}

/**
 * An input: what starts a Familiar's run, and an exchange in its memory.
 * `context` is what it was shown from the room with the input, said by
 * whoever each line names, never by the input's sender.
 */
type Input = { text: string; context?: string; at: number }

export type Said =
  | ({ role: 'person'; author: Author } & Input)
  /** A schedule's prompt, set up earlier and submitted when due. */
  | ({ role: 'scheduled'; creator?: Author } & Input)
  /** Another Familiar's note, handing a room's conversation on (old entries). */
  | ({ role: 'handoff'; from: string } & Input)
  /** Another Familiar's reply in a room, by its name then. */
  | ({ role: 'familiar'; from: string } & Input)
  | { role: 'assistant'; text: string; at: number }

/**
 * A room's context, if it shows anything: its first line says only where
 * the turn was, then what was said there. Without the rest it has nothing
 * to file.
 */
const shown = (data: InRoom | undefined) =>
  data?.context?.includes('\n') ? { context: data.context } : {}

/** Who said what, for the entries people and the assistant wrote. */
export function saidBy(entry: EntryRecord): Said | undefined {
  const message = entry.model?.[0]

  if (!message) {
    return undefined
  }
  const at = message.timestamp

  if (entry.kind === MESSAGE_KIND) {
    const data = entry.data as MessageData
    return {
      role: 'person',
      author: data.author,
      text: withFileNames(withImages(data.text, data.images), data.files),
      ...shown(data),
      at,
    }
  }

  if (entry.kind === SCHEDULED_KIND) {
    const data = entry.data as Partial<ScheduledData> | undefined

    return {
      role: 'scheduled',
      ...(data?.creator && { creator: data.creator }),
      text: data?.prompt ?? textOf(message),
      ...shown(data),
      at,
    }
  }

  if (entry.kind === HANDOFF_KIND) {
    const data = entry.data as HandedOnData

    return {
      role: 'handoff',
      from: data.name,
      text: data.note,
      ...shown(data),
      at,
    }
  }

  if (entry.kind === RELAY_KIND) {
    const data = entry.data as RelayData

    return {
      role: 'familiar',
      from: data.name,
      text: data.text,
      ...shown(data),
      at,
    }
  }

  if (entry.kind === 'pi.assistant') {
    const text = textOf(message)

    // A reply that only called tools has nothing to show.
    return text ? { role: 'assistant', text, at: message.timestamp } : undefined
  }

  return undefined
}
