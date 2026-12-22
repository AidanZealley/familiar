import * as schema from '@earendil-works/pi-schema'
import type { Allow, Operation, Resource } from '../access.ts'
import { declineWaiting } from '../questions/index.ts'
import {
  MESSAGE_KIND,
  MESSAGE_LIMITS,
  type Author,
  type InRoom,
  type MessageData,
} from '../conversation/message.ts'
import type { EntryId, ToolRegistration, Tx } from '@earendil-works/pi-durable'
import { entriesOf } from '../pi/entries.ts'
import { callInput, defineTool, toolAuthor } from '../tools.ts'
import {
  Familiars,
  familiarFor,
  type FamiliarId,
  type FamiliarRecord,
} from '../workspace/familiars.ts'
import {
  appendPosting,
  mentionTokens,
  post,
  REPLY_KIND,
  textMessages,
  type ReplyData,
  type RoomMessageData,
} from './log.ts'
import {
  createRoom,
  dmWith,
  Rooms,
  RoomError,
  updateRoom,
  type RoomId,
} from './rooms.ts'
import { replyingIn } from './status.ts'
import type { TurnTask } from './turn.ts'

/** The tool a Familiar ends a turn with when it has nothing to say. */
export const STAY_QUIET = 'stay_quiet'

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

function resolveNames(
  registry: Readonly<Record<string, FamiliarRecord>>,
  names: readonly string[],
  caller: FamiliarId,
) {
  const ids = names.map((name) => {
    const key = name.trim().toLowerCase()
    const matches = Object.keys(registry).filter(
      (id) => registry[id].name.trim().toLowerCase() === key,
    )
    if (matches.length !== 1) {
      throw new RoomError(
        matches.length
          ? `More than one Familiar is named "${name}".`
          : `No Familiar is named "${name}".`,
      )
    }
    return Number(matches[0]) as FamiliarId
  })
  const others = [...new Set(ids)].filter((id) => id !== caller)
  if (!others.length) {
    throw new RoomError('Name at least one other Familiar.')
  }
  return others
}

/** The tool a Familiar passes a person's message on to another with. */
export const FORWARD_MESSAGE = 'forward_message'

/**
 * What a `forward_message` call did, as its result's details: whom the
 * message went to, by ID and by name then, and the entry it was posted as
 * in their DM. A host follows the answer from it.
 */
export type ForwardedDetails = {
  familiar: FamiliarId
  name: string
  room: RoomId
  entry: EntryId
}

/** How far back in a DM a message to pass on is looked for, in entries. */
const FORWARD_REACH = 200

/** `text` as its words alone, so a quote matches whatever its punctuation. */
const wordsOf = (text: string) =>
  ` ${text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')} `

/**
 * The newest message by `author` in `room` that says `quote`, posted before
 * `before`. Throws a RoomError the model can act on if there's none.
 */
async function quotedMessage(
  tx: Tx,
  room: RoomId,
  author: Author,
  quote: string,
  before: EntryId,
) {
  const words = wordsOf(quote)
  if (!words.trim()) {
    throw new RoomError('Quote some of the words of the message to pass on.')
  }
  let answering = false
  let read = 0
  for await (const entry of entriesOf(tx, {
    conversationId: room,
    maxEntryId: before,
  })) {
    if (++read > FORWARD_REACH) {
      break
    }
    const data = entry.data as unknown as RoomMessageData
    if (
      entry.kind !== MESSAGE_KIND ||
      data.author.id !== author.id ||
      !wordsOf(data.text).includes(words)
    ) {
      continue
    }
    if (entry.id !== before) {
      return data
    }
    answering = true
  }
  throw new RoomError(
    answering
      ? "That's the message you're answering now. Ask whether to pass it on, end your turn, and call this once they agree."
      : 'They said nothing like that here recently. Quote a few words of their message exactly.',
  )
}

const namesParameter = () =>
  schema.arr(schema.str({ description: 'A Familiar’s full workspace name' }))

export function roomTools(turn: TurnTask, allow?: Allow): ToolRegistration[] {
  const stayQuiet = defineTool({
    name: STAY_QUIET,
    description:
      "Say nothing this time, when you weren't addressed directly and have nothing distinct to add, or someone else is better placed to answer, or when a scheduled check found nothing worth telling anyone. Ends your turn.",
    parameters: schema.obj({
      reason: schema.opt(
        schema.str({ description: 'Why; nobody is shown it' }),
      ),
    }),
    replay: 'safe',
    // Ends the run without posting a room reply.
    execute: async () => ({
      ...text('You stayed quiet.'),
      control: { terminate: true },
    }),
  })

  if (!allow) {
    return [stayQuiet]
  }

  /** Whether the person a call acts for may name Familiars and do `operation`. */
  const mayInvite = async (
    author: Author | undefined,
    operation: Operation,
    resource?: Resource,
  ) =>
    !!author &&
    (await allow(author, 'familiars.list')) === true &&
    (await allow(author, operation, resource)) === true

  const create = defineTool({
    name: 'create_room',
    description:
      'Request approval to create a named room with other Familiars and start a discussion. You join the room automatically.',
    annotations: { destructiveHint: true },
    parameters: schema.obj({
      name: schema.str({ description: 'Name for the new room' }),
      familiars: namesParameter(),
      brief: schema.str({
        minLength: 1,
        maxLength: MESSAGE_LIMITS.text,
        description:
          'Opening message explaining what to work on and including any context the invitees need',
      }),
    }),
    execute: async ({ name, familiars, brief }, api, context) => {
      const author = await api.commit(
        (tx) => toolAuthor(tx, api.taskId),
        context,
      )
      if (!(await mayInvite(author, 'rooms.create'))) {
        throw new RoomError('The requester cannot create rooms with Familiars.')
      }
      const at = api.now()
      const room = await api.commit(async (tx) => {
        const input = await callInput(tx, api.taskId)
        const cause = (input?.data as InRoom | undefined)?.entry
        if (cause === undefined) {
          throw new RoomError('Start the discussion from a room conversation.')
        }
        const caller = await familiarFor(tx, api.conversationId)
        const registry = (await tx.doc(Familiars)).familiars
        const others = resolveNames(registry, familiars, caller)
        const id = await createRoom(tx, {
          name,
          familiars: [caller, ...others],
        })
        const data: ReplyData = {
          familiar: caller,
          name: registry[caller].name,
          cause,
          outcome: 'answered',
          depth: 0,
          at,
          messages: textMessages(brief, at),
        }
        await appendPosting(
          tx,
          turn,
          id,
          {
            requestId: `create-room:${api.taskId}`,
            entry: { kind: REPLY_KIND, data },
          },
          others.map((familiar) => ({ familiar, addressed: 'mention' })),
        )
        return id
      }, context)
      return {
        ...text(
          `Created room "${name}" (room ID ${room}) and sent the opening message.`,
        ),
        details: { room },
      }
    },
  })

  const add = defineTool({
    name: 'add_to_room',
    description:
      'Request approval to add Familiars to the named room you are replying in. After they join, mention them in your reply to ask them to contribute.',
    annotations: { destructiveHint: true },
    parameters: schema.obj({ familiars: namesParameter() }),
    execute: async ({ familiars }, api, context) => {
      const { author, room } = await api.commit(
        async (tx) => ({
          author: await toolAuthor(tx, api.taskId),
          room: ((await callInput(tx, api.taskId))?.data as InRoom | undefined)
            ?.room,
        }),
        context,
      )
      if (
        room === undefined ||
        !(await mayInvite(author, 'rooms.update', { room }))
      ) {
        throw new RoomError('The requester cannot add Familiars to this room.')
      }
      const added = await api.commit(async (tx) => {
        const record = (await tx.doc(Rooms)).rooms[room]
        const caller = await familiarFor(tx, api.conversationId)
        if (
          record?.kind !== 'room' ||
          record.archived ||
          !record.familiars.includes(caller)
        ) {
          throw new RoomError(
            'You can only add Familiars to an open named room you are in.',
          )
        }
        const registry = (await tx.doc(Familiars)).familiars
        const others = resolveNames(registry, familiars, caller)
        await updateRoom(tx, room, {
          familiars: [...new Set([...record.familiars, ...others])],
        })
        return others.map((id) => ({ id, name: registry[id].name }))
      }, context)
      const mentions = [...mentionTokens(added).keys()]
      return text(
        `In the room: ${added.map(({ name }) => name).join(', ')}.` +
          (mentions.length
            ? ` To ask for their help, use these exact mentions in your reply: ${mentions.join(', ')}.`
            : ''),
      )
    },
  })

  const forward = defineTool({
    name: FORWARD_MESSAGE,
    description:
      "Pass on a message the person sent you in this DM to another Familiar, who answers it in their own DM with the person. The message goes in the person's own words, with its images and files. Ask first and end your turn: this can't pass on the message you're answering now, only one from before it.",
    annotations: { destructiveHint: false },
    parameters: schema.obj({
      familiar: schema.str({ description: 'The Familiar’s full name' }),
      quote: schema.str({
        minLength: 1,
        maxLength: MESSAGE_LIMITS.text,
        description:
          'Words copied exactly from the message to pass on, enough to tell it from others',
      }),
      context: schema.opt(
        schema.str({
          maxLength: MESSAGE_LIMITS.note,
          description:
            "What the other Familiar needs to know that the message doesn't say, in your words. They see nothing else of this conversation.",
        }),
      ),
    }),
    // A rerun finds the message already posted, by its request ID.
    replay: 'safe',
    execute: async ({ familiar, quote, context: added }, api, context) => {
      const found = await api.commit(async (tx) => {
        const input = await callInput(tx, api.taskId)
        const { room, entry } = (input?.data ?? {}) as InRoom
        const record =
          room === undefined ? undefined : (await tx.doc(Rooms)).rooms[room]
        if (
          input?.kind !== MESSAGE_KIND ||
          record?.kind !== 'dm' ||
          entry === undefined
        ) {
          throw new RoomError(
            'You can only pass on a message while answering someone in your DM.',
          )
        }
        const { author, note } = input.data as MessageData
        const caller = await familiarFor(tx, api.conversationId)
        const registry = (await tx.doc(Familiars)).familiars
        const [to] = resolveNames(registry, [familiar], caller)
        const message = await quotedMessage(
          tx,
          room as RoomId,
          author,
          quote,
          entry,
        )
        return {
          to,
          toName: registry[to].name,
          from: { familiar: caller, name: registry[caller].name },
          author,
          message,
          // How they're listening now, not when they first said it.
          note,
        }
      }, context)
      const { to, toName, from, author, message, note } = found
      if (!(await mayInvite(author, 'familiars.dm', { familiar: to }))) {
        throw new RoomError('The requester cannot message that Familiar.')
      }
      // Its own commit: making a DM writes, and posting reads first.
      const room = await api.commit((tx) => dmWith(tx, to, author.id), context)
      if (!(await mayInvite(author, 'rooms.post', { room }))) {
        throw new RoomError('The requester cannot message that Familiar.')
      }
      const at = api.now()
      const { entry } = await api.commit(async (tx) => {
        // As when the person sends it: a Familiar waiting on them there
        // gets this instead.
        await declineWaiting(tx, await replyingIn(tx, room, [to]))
        return post(
          tx,
          turn,
          room,
          {
            kind: MESSAGE_KIND,
            data: {
              author,
              text: message.text,
              ...(note !== undefined && { note }),
              forwardedBy: {
                ...from,
                ...(added?.trim() && { context: added.trim() }),
              },
              ...(message.images && { images: message.images }),
              ...(message.files && { files: message.files }),
              at,
            },
          },
          `forward:${api.taskId}`,
        )
      }, context)
      return {
        ...text(
          `Passed on to ${toName}, who answers in their own DM. Say so in a few words, and leave the answer to them.`,
        ),
        details: {
          familiar: to,
          name: toName,
          room,
          entry,
        } satisfies ForwardedDetails,
      }
    },
  })

  return [stayQuiet, create, add, forward]
}
