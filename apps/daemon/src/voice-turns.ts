import type { Message } from '@earendil-works/pi-ai'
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

/**
 * Spoken turns with a Familiar, mounted at `/voice/turns`, for voice devices
 * such as Home Assistant's: a person's words go to their DM with the
 * Familiar, and its reply comes back as text to read aloud while it's
 * written. Nothing is kept here: the DM holds the exchange, and a request
 * only reads it after posting, so a caller that hangs up loses only the
 * speech. The reply still lands in the DM.
 */

/** One line of a turn's NDJSON response. */
export type VoiceLine =
  | { type: 'say'; text: string }
  | { type: 'done'; outcome: 'answered' | 'failed' | 'stopped' | 'question' }

export type VoiceTurnOptions = {
  workspace: Pick<Workspace, 'familiars' | 'rooms'>
  /** Who speaks: the owner, whose DMs the turns go to. */
  person: Author
}

/** The longest `location` a device may name. */
const LOCATION_LENGTH = 100

/** What a Familiar is told with spoken words, from where they were said. */
export const spokenNote = (location?: string) =>
  `Spoken aloud to a voice device${location ? ` in ${location}` : ''}. ` +
  'Your reply will be read aloud, so keep it brief and plain.'

export function voiceTurnRoutes({ workspace, person }: VoiceTurnOptions) {
  return new Hono().post(
    '/',
    validator('json', (body, c) => {
      const { familiar, text, location, requestId } = (body ?? {}) as Record<
        string,
        unknown
      >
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
      return {
        familiar: familiar as number,
        text,
        requestId,
        location: (location as string | undefined)?.trim() || undefined,
      }
    }),
    async (c) => {
      const { familiar, text, requestId, location } = c.req.valid('json')
      const found = (await workspace.familiars.list()).find(
        ({ id }) => id === familiar,
      )
      if (!found) {
        return c.json({ error: 'No such Familiar.' }, 404)
      }
      const dm = await workspace.rooms.dm(found.id, person.id)
      const room = (await workspace.rooms.get(dm, person.id))!
      let entry: Awaited<ReturnType<RoomApi['post']>>
      try {
        entry = await room.post({
          author: person,
          text,
          note: spokenNote(location),
          requestId,
        })
      } catch (error) {
        if (error instanceof MessageError || error instanceof RoomError) {
          return c.json({ error: error.message }, 400)
        }
        throw error
      }
      const turns = await room.watchTurns()
      return new Response(reading(room, turns, found.id, found.name, entry), {
        headers: { 'content-type': 'application/x-ndjson' },
      })
    },
  )
}

type Ending = ReplyData | 'question' | 'unreadable' | undefined

/**
 * `familiar`'s reply to `entry` as lines to read aloud: what it writes, a
 * paragraph at a time as each is finished, then the rest once it has
 * replied, then how the turn ended. A question for the person ends the
 * reading early: it's theirs to answer in the app. `turns` is the room's
 * activity, watched until the reading ends or the caller leaves.
 */
function reading(
  room: RoomApi,
  turns: Awaited<ReturnType<RoomApi['watchTurns']>>,
  familiar: number,
  name: string,
  entry: Awaited<ReturnType<RoomApi['post']>>,
) {
  const encoder = new TextEncoder()
  const line = (value: VoiceLine) =>
    encoder.encode(`${JSON.stringify(value)}\n`)
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const say = (text: string) =>
        controller.enqueue(line({ type: 'say', text }))
      const speech = createSpeech(say)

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
            (ending?.messages ?? [])
              .filter((message) => message.role === 'assistant')
              .map(wordsOf),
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
        const message = turn.generation?.message as Message | undefined
        speech.hear(turn.round, message ? wordsOf(message) : '')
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
      controller.enqueue(line({ type: 'done', outcome: end(ending) }))
      controller.close()
    },
    cancel: async () => {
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

/**
 * What's been read aloud of a reply, round by round. Each of a run's tool
 * rounds writes its own message, and only the current one is live, so a
 * round's paragraphs are read as each is finished, its last once a later
 * round starts or the reply arrives. `spoken` counts what's been read of
 * each round, so nothing is read twice and rounds are read in order.
 */
export function createSpeech(say: (text: string) => void) {
  const spoken: number[] = []
  const heard: string[] = []
  const read = (round: number, blocks: string[]) => {
    for (const block of blocks.slice(spoken[round] ?? 0)) {
      const words = speakable(block).trim()
      if (words) {
        say(words)
      }
    }
    spoken[round] = Math.max(spoken[round] ?? 0, blocks.length)
  }
  return {
    /** The live text of `round` so far. Earlier rounds are finished. */
    hear(round: number, text: string) {
      for (let earlier = 0; earlier < round; earlier++) {
        read(earlier, paragraphs(heard[earlier] ?? '', true))
      }
      heard[round] = text
      read(round, paragraphs(text, false))
    },
    /** Each round's final text, in order, once the reply is posted. */
    finish(rounds: readonly string[]) {
      rounds.forEach((text, round) => read(round, paragraphs(text, true)))
    },
  }
}

/**
 * `markdown`'s paragraphs: blocks a blank line ends, outside code blocks.
 * The last is left out unless `all`, as more may yet be written to it.
 */
export function paragraphs(markdown: string, all: boolean) {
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
  if (all && block.length) {
    blocks.push(block.join('\n'))
  }
  return blocks
}
