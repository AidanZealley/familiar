import type { Message, ToolCall } from '@earendil-works/pi-ai'
import {
  MessageError,
  RoomError,
  type Author,
  type ReplyData,
  type RoomActivity,
  type RoomApi,
  type Workspace,
} from '@familiar-ai/core'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { speakable } from './speakable.ts'
import type { RequestKind, Understand } from './voice-request.ts'

/**
 * Spoken turns with a Familiar, mounted at `/voice/turns`, for voice devices
 * such as Home Assistant's: a person's words go to their DM with the
 * Familiar they're for, the one they name or else the device's own. A short
 * acknowledgment comes back at once, to say while it thinks, then its reply
 * as text to read aloud while it's written, a sentence at a time, with a
 * line for each tool it uses. Nothing is kept here: the DM holds the exchange, and a request
 * only reads it after posting, so a caller that hangs up loses only the
 * speech. The reply still lands in the DM.
 *
 * Someone who says they want to talk something over opens a chat: the
 * device listens again after each reply, without its wake word, until they
 * say they're done. The device keeps that state, as only it knows when no
 * one answered: a turn's last line says a chat is open, and the next turn
 * says so back.
 */

/**
 * One line of a turn's NDJSON response: which Familiar is answering, first,
 * then its acknowledgment, said while it thinks, then a sentence to say, a
 * tool the Familiar is calling after what it has said so far, or how the
 * turn ended, with `chat` if the device should listen for more. Later `ack`
 * lines say it's still working, after a while with nothing said, naming the
 * tool it's using if any; like the first, they're never part of its reply.
 */
export type VoiceLine =
  | { type: 'familiar'; id: number; name: string }
  | { type: 'ack'; text: string }
  | { type: 'say'; text: string }
  | { type: 'tool'; id: string; name: string }
  | {
      type: 'done'
      outcome: 'answered' | 'failed' | 'stopped' | 'question'
      chat?: true
    }

export type VoiceTurnOptions = {
  workspace: Pick<Workspace, 'familiars' | 'rooms'>
  /** Who speaks: the owner, whose DMs the turns go to. */
  person: Author
  /**
   * Who words are for and what they ask; without it, the device's own
   * Familiar answers, acknowledging as if asked to find something out.
   */
  understand?: Understand
}

/** What a Familiar says at once, while it thinks, by what's asked of it. */
export const ACKNOWLEDGMENTS: Record<RequestKind, readonly string[]> = {
  act: ['On it.', 'Sure.', 'Will do.'],
  ask: ['Let me check.', 'One sec.', 'Let me see.'],
  chat: ['Hmm.', 'Mm.'],
}

/** What's said at once to words that only end a chat. */
export const FAREWELLS = ['Okay.', 'Alright.']

/** What's said, after a while with nothing said, while it still works. */
export const PROGRESS = [
  'Still working on it.',
  'Still on it.',
  'Bear with me.',
]

/**
 * Tools never named in progress: steps toward another, or, for `codemode`,
 * a script whose own calls are named instead.
 */
const STEP_TOOLS = new Set(['codemode', 'stay_quiet'])

/** What a Familiar is doing with tools it often uses. */
const TOOL_ACTIVITIES: Record<string, string> = {
  web_search: 'searching the web',
  web_fetch: 'reading a web page',
  recall: 'checking my memory',
  read_memory: 'checking my memory',
}

const words = (name: string) => name.replace(/[_-]+/g, ' ').trim()

/**
 * What a Familiar is doing with the tool `name`, for saying it's still
 * working: an MCP server's tools by the server, as
 * `mcp__home-assistant__HassTurnOn` reads as `working with home assistant`,
 * browser tools as the browser, and any other by its name in words.
 */
export const toolActivity = (name: string) => {
  if (STEP_TOOLS.has(name)) {
    return undefined
  }
  const server = /^mcp__(.+?)__/.exec(name)?.[1]
  if (server) {
    return `working with ${words(server)}`
  }
  if (name.startsWith('browser_')) {
    return 'using the browser'
  }
  return TOOL_ACTIVITIES[name] ?? `using ${words(name)}`
}

/** How long a turn stays quiet before saying it's still working, then again. */
export const QUIET = { first: 10_000, again: 20_000 }

const pick = (phrases: readonly string[]) =>
  phrases[Math.floor(Math.random() * phrases.length)]!

/** The longest `location` a device may name. */
const LOCATION_LENGTH = 100

/** Where words leave a chat: open for more, or ended by them. */
type ChatState = 'open' | 'ended'

/** What a Familiar is told of the chat it's in. */
const CHAT_NOTES: Record<ChatState, string> = {
  open:
    ' This is a back-and-forth conversation: they can answer straight after ' +
    'your reply, so talk it through with them a little at a time, and ' +
    "don't ask whether there's anything else.",
  ended:
    ' They are ending the conversation, so do anything they just asked, ' +
    "sign off in a few words and don't ask anything.",
}

/**
 * What a Familiar is told with spoken words: from where they were said, the
 * acknowledgment already said for it, and the chat they're part of, if any.
 */
export const spokenNote = (
  acknowledged: string,
  location?: string,
  chat?: ChatState,
) =>
  `Spoken aloud to a voice device${location ? ` in ${location}` : ''}. ` +
  'Your reply will be read aloud, so keep it brief and plain. ' +
  `“${acknowledged}” has been said for you already, so don't acknowledge again.` +
  (chat ? CHAT_NOTES[chat] : '')

export function voiceTurnRoutes({
  workspace,
  person,
  understand,
}: VoiceTurnOptions) {
  return new Hono().post(
    '/',
    validator('json', (body, c) => {
      const { familiar, text, location, requestId, chat } = (body ??
        {}) as Record<string, unknown>
      if (!Number.isSafeInteger(familiar)) {
        return c.json({ error: 'familiar must be a Familiar’s ID' }, 400)
      }
      if (typeof text !== 'string' || typeof requestId !== 'string') {
        return c.json({ error: 'text and requestId are required' }, 400)
      }
      if (
        location !== undefined &&
        (typeof location !== 'string' || location.length > LOCATION_LENGTH)
      ) {
        return c.json(
          {
            error: `location must be text of at most ${LOCATION_LENGTH} characters`,
          },
          400,
        )
      }
      if (chat !== undefined && typeof chat !== 'boolean') {
        return c.json({ error: 'chat must be true or false' }, 400)
      }
      return {
        familiar: familiar as number,
        text,
        requestId,
        chatting: chat ?? false,
        location: (location as string | undefined)?.trim() || undefined,
      }
    }),
    async (c) => {
      const { familiar, text, requestId, location, chatting } =
        c.req.valid('json')
      const familiars = await workspace.familiars.list()
      if (!familiars.some(({ id }) => id === familiar)) {
        return c.json({ error: 'No such Familiar.' }, 404)
      }
      const understood = understand
        ? await understand(text, familiars, familiar, chatting)
        : { familiar, kind: 'ask' as const, chat: chatting }
      const found = familiars.find(({ id }) => id === understood.familiar)!
      const { kind, chat } = understood
      const state = chat ? 'open' : chatting ? 'ended' : undefined
      const ack = pick(
        state === 'ended' && kind === 'chat'
          ? FAREWELLS
          : ACKNOWLEDGMENTS[kind],
      )
      const dm = await workspace.rooms.dm(found.id, person.id)
      const room = (await workspace.rooms.get(dm, person.id))!
      let entry: Awaited<ReturnType<RoomApi['post']>>
      try {
        entry = await room.post({
          author: person,
          text,
          note: spokenNote(ack, location, state),
          requestId,
        })
      } catch (error) {
        if (error instanceof MessageError || error instanceof RoomError) {
          return c.json({ error: error.message }, 400)
        }
        throw error
      }
      const turns = await room.watchTurns()
      return new Response(reading(room, turns, found, ack, entry, chat), {
        headers: { 'content-type': 'application/x-ndjson' },
      })
    },
  )
}

type Ending = ReplyData | 'question' | 'unreadable' | undefined

/**
 * `familiar`'s reply to `entry` as lines to read aloud: who's answering and
 * `ack`, its acknowledgment, then what it writes, that it's still working
 * whenever it's been quiet a while, a
 * paragraph at a time as each is finished, then the rest once it has
 * replied, then how the turn ended. A question for the person ends the
 * reading early: it's theirs to answer in the app. An answered turn keeps
 * its `chat` open; any other ends it. `turns` is the room's
 * activity, watched until the reading ends or the caller leaves.
 */
function reading(
  room: RoomApi,
  turns: Awaited<ReturnType<RoomApi['watchTurns']>>,
  { id: familiar, name }: { id: number; name: string },
  ack: string,
  entry: Awaited<ReturnType<RoomApi['post']>>,
  chat: boolean,
) {
  const encoder = new TextEncoder()
  const line = (value: VoiceLine) =>
    encoder.encode(`${JSON.stringify(value)}\n`)
  // The wait, while nothing's said, before saying it's still working. Cleared
  // once the turn ends or its caller goes.
  let quiet: ReturnType<typeof setTimeout> | undefined
  const hush = () => clearTimeout(quiet)
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      // What it's doing with the tool it last started, until it next
      // speaks, to say while it's still working.
      let using: string | undefined
      // The calls running tools have made, such as a script's, by call ID.
      const nested = new Set<string>()
      // After `ms` with nothing said, says it's still working, then again
      // while it stays quiet.
      const waitQuietly = (ms: number) => {
        hush()
        quiet = setTimeout(() => {
          const text = using ? `Still ${using}.` : pick(PROGRESS)
          send({ type: 'ack', text }, QUIET.again)
        }, ms)
      }

      // Anything said starts the wait over, `quietFor` long.
      const send = (value: VoiceLine, quietFor = QUIET.first) => {
        controller.enqueue(line(value))
        if (value.type === 'tool') {
          using = toolActivity(value.name) ?? using
        } else if (value.type === 'say' || value.type === 'ack') {
          if (value.type === 'say') {
            using = undefined
          }
          waitQuietly(quietFor)
        }
      }
      const say = (text: string) => send({ type: 'say', text })
      send({ type: 'familiar', id: familiar, name })
      send({ type: 'ack', text: ack })
      const speech = createSpeech(send)

      // How the turn ended, said aloud; the done line's outcome.
      const end = (
        ending: Ending,
      ): Extract<VoiceLine, { type: 'done' }>['outcome'] => {
        if (ending === 'question') {
          say(`${name} has a question for you in the app.`)
          return 'question'
        }
        if (ending === 'unreadable') {
          say(`Something went wrong waiting for ${name}.`)
          return 'failed'
        }
        // A Familiar that stayed quiet says nothing.
        if (ending === undefined || ending.outcome === 'answered') {
          speech.finish(
            (ending?.messages ?? []).filter(
              (message) => message.role === 'assistant',
            ),
          )
          return 'answered'
        }
        if (ending.outcome === 'stopped') {
          say(`${name} was stopped.`)
          return 'stopped'
        }
        say(`${name} couldn't answer that.`)
        return 'failed'
      }

      // The turn ends with its replies, or sooner with a question. Neither
      // rejects: a failure to read the replies is the turn's failure.
      let ask!: () => void
      const asked = new Promise<'question'>((resolve) => {
        ask = () => resolve('question')
      })
      const replied = room.replies(entry).then(
        (replies) => replies.find((reply) => reply.familiar === familiar),
        () => 'unreadable' as const,
      )

      const hear = (activity: RoomActivity) => {
        const turn = activity[familiar]
        if (turn?.status !== 'running' || turn.cause !== entry) {
          return
        }
        if (turn.questions?.length) {
          ask()
        }
        for (const call of turn.nestedTools ?? []) {
          if (!nested.has(call.callId)) {
            nested.add(call.callId)
            using = toolActivity(call.name) ?? using
          }
        }
        speech.hear(turn.round, turn.generation?.message as Message | undefined)
      }

      let ending: Ending
      try {
        hear(turns.value)
        turns.start(async (call) => {
          if (call.kind === 'value') {
            hear(call.value)
          }
        })
        ending = await Promise.race([replied, asked])
      } finally {
        // Nothing live is read after this, so the reply's rest follows it.
        await turns.stop()
      }
      const outcome = end(ending)
      hush()
      controller.enqueue(
        line({
          type: 'done',
          outcome,
          ...(chat && outcome === 'answered' && { chat }),
        }),
      )
      controller.close()
    },
    cancel: async () => {
      hush()
      await turns.stop()
    },
  })
}

/** A message's words, without its tool calls or thinking. */
const wordsOf = (message: Message) =>
  typeof message.content === 'string'
    ? message.content
    : message.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n')

/** A message's tool calls, as far as they're written. */
const callsOf = (message: Message) =>
  typeof message.content === 'string'
    ? []
    : message.content.filter(
        (part): part is ToolCall => part.type === 'toolCall',
      )

/**
 * What's been read aloud of a reply, round by round. Each of a run's tool
 * rounds writes its own message, and only the current one is live, so a
 * round's sentences are read as each is finished, and its last once it
 * calls a tool, a later round starts or the reply arrives. A round's tool
 * calls follow its words. `spoken` counts what's been read of each round
 * and `called` the calls sent, so nothing is sent twice and rounds go in
 * order.
 */
export function createSpeech(send: (line: VoiceLine) => void) {
  const spoken: number[] = []
  const called = new Set<string>()
  const heard: (Message | undefined)[] = []
  const read = (round: number, message: Message | undefined, all: boolean) => {
    const calls = message ? callsOf(message) : []
    // Words come before a message's tool calls, so a call ends them.
    const said = sentences(
      message ? wordsOf(message) : '',
      all || calls.length > 0,
    )
    for (const text of said.slice(spoken[round] ?? 0)) {
      send({ type: 'say', text })
    }
    spoken[round] = Math.max(spoken[round] ?? 0, said.length)
    for (const { id, name } of calls) {
      // A call is named once it streams, so it is whole by its round's end.
      if (id && name && !called.has(id)) {
        called.add(id)
        send({ type: 'tool', id, name })
      }
    }
  }
  return {
    /** The live message of `round` so far. Earlier rounds are finished. */
    hear(round: number, message: Message | undefined) {
      for (let earlier = 0; earlier < round; earlier++) {
        read(earlier, heard[earlier], true)
      }
      heard[round] = message
      read(round, message, false)
    },
    /** Each round's final message, in order, once the reply is posted. */
    finish(rounds: readonly Message[]) {
      rounds.forEach((message, round) => read(round, message, true))
    },
  }
}

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

/**
 * `markdown`'s sentences as they're read aloud. The last is left out unless
 * `all`, as more may yet be written to it. Marks a partial paragraph hasn't
 * closed yet are dropped rather than read.
 */
export function sentences(markdown: string, all: boolean) {
  const said: string[] = []
  const blocks = paragraphs(markdown)
  blocks.forEach((block, index) => {
    const live = !all && index === blocks.length - 1
    const words = [...segmenter.segment(speakable(block))]
      .map(({ segment }) => segment.replace(/[*`]/g, '').trim())
      .filter(Boolean)
    said.push(...(live ? words.slice(0, -1) : words))
  })
  return said
}

/** `markdown`'s paragraphs: blocks a blank line ends, outside code blocks. */
function paragraphs(markdown: string) {
  const blocks: string[] = []
  let block: string[] = []
  let fence: string | undefined
  for (const line of markdown.split('\n')) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1]
    if (marker && (fence === undefined || marker === fence)) {
      fence = fence === undefined ? marker : undefined
    } else if (fence === undefined && !line.trim()) {
      if (block.length) {
        blocks.push(block.join('\n'))
      }
      block = []
      continue
    }
    block.push(line)
  }
  if (block.length) {
    blocks.push(block.join('\n'))
  }
  return blocks
}
