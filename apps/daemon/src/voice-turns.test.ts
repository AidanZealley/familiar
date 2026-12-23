import type { DisplayView } from '@familiar-ai/web/display'
import type { Message } from '@earendil-works/pi-ai'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { MemoryStorage } from '@earendil-works/pi-durable'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import {
  openWorkspace,
  type ReplyData,
  type RoomActivity,
  type RoomApi,
} from '@familiar-ai/core'
import { scriptedModels } from '@familiar-ai/core/models/scripted'
import { openDisplays } from './displays/displays.ts'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
  ACKNOWLEDGMENTS,
  createSpeech,
  FAREWELLS,
  PROGRESS,
  QUIET,
  sentences,
  spokenNote,
  voiceTurnRoutes,
  type VoiceLine,
  type VoiceTurnOptions,
} from './voice-turns.ts'

const AIDAN = { id: 'owner', name: 'Aidan' }

const turn = (body: object) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** A response's NDJSON lines, read to its end. */
const lines = async (response: Response) =>
  (await response.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as VoiceLine)

test('sentences end at stops and blank lines, outside code blocks, the last only once it is all there', () => {
  const text = 'One. Two\nlines.\n\n```\na\n\nb\n```\n\nThree **bo'
  expect(sentences(text, false)).toEqual(['One.', 'Two lines.', 'Code block.'])
  expect(sentences(text, true)).toEqual([
    'One.',
    'Two lines.',
    'Code block.',
    'Three bo.',
  ])
})

/** An assistant message with `text`, then a call to each of `tools`. */
const said = (text: string, ...tools: string[]) =>
  ({
    role: 'assistant',
    content: [
      { type: 'text', text },
      ...tools.map((name) => ({
        type: 'toolCall',
        id: `call-${name}`,
        name,
        arguments: {},
      })),
    ],
  }) as unknown as Message

test('speech reads each sentence once, round by round and in order, with its tool calls after its words', () => {
  const lines: VoiceLine[] = []
  const speech = createSpeech((line) => lines.push(line))
  speech.hear(0, said('Let me **check** the'))
  expect(lines).toEqual([])
  // A tool call ends its round's words.
  speech.hear(0, said('Let me **check** the heating.', 'HassGet'))
  expect(lines).toEqual([
    { type: 'say', text: 'Let me check the heating.' },
    { type: 'tool', id: 'call-HassGet', name: 'HassGet' },
  ])
  speech.hear(1, said("It's 19 degrees. The heat"))
  speech.finish([
    said('Let me **check** the heating.', 'HassGet'),
    said("It's 19 degrees. The heating is on.\n\n```\ncode\n```"),
  ])
  expect(lines.slice(2)).toEqual([
    { type: 'say', text: "It's 19 degrees." },
    { type: 'say', text: 'The heating is on.' },
    { type: 'say', text: 'Code block.' },
  ])
})

test('a spoken turn goes to the DM of the Familiar it names, with where it was said, and streams the reply to read aloud', async () => {
  const shown: (string | undefined)[] = []
  const workspace = await openWorkspace({
    storage: new MemoryStorage(),
    models: scriptedModels((request) => {
      if (request.type === 'message') {
        shown.push(request.note)
        return fauxAssistantMessage(
          "It's **19** degrees.\n\nThe heating is on.",
        )
      }
      return fauxAssistantMessage('Done.')
    }),
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    codemodeSandbox: new CodemodeSandbox(),
  })
  onTestFinished(() => workspace.dismiss())
  const glados = await workspace.familiars.create({ name: 'GLaDOS' })
  const { id } = await workspace.familiars.create({ name: 'Printy' })
  const app = voiceTurnRoutes({
    workspace,
    person: AIDAN,
    // As a classifier would choose: the Familiar named, else the usual one.
    understand: async (text, familiars, usual) => ({
      familiar: familiars.find(({ name }) => text.includes(name))?.id ?? usual,
      kind: 'act',
      chat: false,
    }),
  })

  const response = await app.request(
    '/',
    turn({
      familiar: glados.id,
      text: "Ask Printy what's the temperature in here?",
      location: "Kids' room",
      requestId: 'r1',
    }),
  )
  expect(response.headers.get('content-type')).toBe('application/x-ndjson')
  const [familiar, ack, ...rest] = await lines(response)
  expect(familiar).toEqual({ type: 'familiar', id, name: 'Printy' })
  // Acknowledged at once, as fits being asked to do something.
  expect(ack).toEqual({ type: 'ack', text: expect.any(String) })
  const said = (ack as { text: string }).text
  expect(ACKNOWLEDGMENTS.act).toContain(said)
  expect(rest).toEqual([
    { type: 'say', text: "It's 19 degrees." },
    { type: 'say', text: 'The heating is on.' },
    { type: 'done', outcome: 'answered' },
  ])
  // Told what was said for it, so it doesn't say it again.
  expect(shown).toEqual([spokenNote(said, "Kids' room")])
  expect(shown[0]).toContain("in Kids' room")

  // The exchange is in the owner's DM, as typed messages are.
  const dm = (await workspace.rooms.get(
    await workspace.rooms.dm(id, AIDAN.id),
  ))!
  const { items } = await dm.history({ order: 'ascending' }, 10)
  expect(items[0]!.data).toMatchObject({
    author: AIDAN,
    text: "Ask Printy what's the temperature in here?",
  })
})

test('refuses an unknown Familiar or a malformed turn, posting nothing', async () => {
  const workspace = {
    familiars: { list: async () => [{ id: 1, name: 'GLaDOS' }] },
    rooms: {},
  } as unknown as VoiceTurnOptions['workspace']
  const app = voiceTurnRoutes({ workspace, person: AIDAN })
  const status = async (body: object) =>
    (await app.request('/', turn(body))).status
  expect(await status({ familiar: 2, text: 'Hi', requestId: 'a' })).toBe(404)
  expect(await status({ familiar: '1', text: 'Hi', requestId: 'a' })).toBe(400)
  expect(await status({ familiar: 1, requestId: 'a' })).toBe(400)
  expect(
    await status({ familiar: 1, text: 'Hi', requestId: 'a', location: 7 }),
  ).toBe(400)
  expect(
    await status({ familiar: 1, text: 'Hi', requestId: 'a', chat: 'yes' }),
  ).toBe(400)
  expect(
    await status({ familiar: 1, text: 'Hi', requestId: 'a', answering: 1 }),
  ).toBe(400)
})

/** A room whose activity and replies the test plays out. */
function playedRoom(understand?: VoiceTurnOptions['understand']) {
  const notes: string[] = []
  let listener: ((call: never) => Promise<void>) | undefined
  let reply!: (replies: ReplyData[]) => void
  const watch = {
    value: {} as RoomActivity,
    start: (next: typeof listener) => {
      listener = next
    },
    stop: async () => ({ kind: 'stopped' as const }),
    closed: new Promise(() => {}),
  }
  const room = {
    post: async ({ note }: { note: string }) => {
      notes.push(note)
      return 5
    },
    history: async () => ({ items: [] }),
    watchTurns: async () => watch,
    replies: () => new Promise<ReplyData[]>((resolve) => (reply = resolve)),
  } as unknown as RoomApi
  const workspace = {
    familiars: { list: async () => [{ id: 1, name: 'GLaDOS' }] },
    rooms: { dm: async () => 9, get: async () => room },
  } as unknown as VoiceTurnOptions['workspace']
  const show = async (activity: RoomActivity) => {
    watch.value = activity
    await listener?.({ kind: 'value', value: activity, ops: [] } as never)
  }
  const running = (
    round: number,
    message: string | Message,
    more: object = {},
  ) =>
    show({
      1: {
        familiar: 1,
        cause: 5,
        status: 'running',
        round,
        generation: {
          attempt: 0,
          message: typeof message === 'string' ? said(message) : message,
        },
        ...more,
      },
    } as unknown as RoomActivity)
  return {
    app: voiceTurnRoutes({
      workspace,
      person: AIDAN,
      ...(understand && { understand }),
    }),
    notes,
    running,
    reply: (data: Partial<ReplyData>) =>
      reply([{ familiar: 1, cause: 5, messages: [], ...data } as ReplyData]),
  }
}

/** Reads `response`'s lines as they arrive, after who's answering. */
async function reader(response: Response) {
  const lines = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  const next = async () => {
    while (!buffered.includes('\n')) {
      const { value, done } = await lines.read()
      if (done) {
        return undefined
      }
      buffered += value
    }
    const at = buffered.indexOf('\n')
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    return JSON.parse(line) as VoiceLine
  }
  expect(await next()).toEqual({ type: 'familiar', id: 1, name: 'GLaDOS' })
  // Without understanding, acknowledged as if asked to find something out.
  const ack = await next()
  expect(ack).toMatchObject({ type: 'ack' })
  expect(ACKNOWLEDGMENTS.ask).toContain((ack as { text: string }).text)
  return next
}

test('speaks each finished sentence while the Familiar is still writing, then the rest from its reply', async () => {
  const { app, running, reply } = playedRoom()
  const next = await reader(
    await app.request('/', turn({ familiar: 1, text: 'Hi', requestId: 'a' })),
  )

  await running(0, 'Let me check.')
  await running(1, 'Done: the bedroom')
  expect(await next()).toEqual({ type: 'say', text: 'Let me check.' })
  await running(1, 'Done: the bedroom is winding down. Sleep')
  expect(await next()).toEqual({
    type: 'say',
    text: 'Done: the bedroom is winding down.',
  })

  reply({
    outcome: 'answered',
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'Let me check.' }] },
      { role: 'toolResult', content: [] },
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Done: the bedroom is winding down. Sleep well.',
          },
        ],
      },
    ] as unknown as ReplyData['messages'],
  })
  expect(await next()).toEqual({ type: 'say', text: 'Sleep well.' })
  expect(await next()).toEqual({ type: 'done', outcome: 'answered' })
  expect(await next()).toBeUndefined()
})

test('says it is still working while quiet a while, until the turn ends', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { app, running, reply } = playedRoom()
  const next = await reader(
    await app.request('/', turn({ familiar: 1, text: 'Hi', requestId: 'a' })),
  )
  const progress = async () => {
    const said = await next()
    expect(said).toMatchObject({ type: 'ack' })
    expect(PROGRESS).toContain((said as { text: string }).text)
  }

  // Quiet since the acknowledgment, then again while it stays quiet.
  vi.advanceTimersByTime(QUIET.first)
  await progress()
  vi.advanceTimersByTime(QUIET.again)
  await progress()

  // Anything said starts the wait over.
  await running(0, 'Checking. More')
  expect(await next()).toEqual({ type: 'say', text: 'Checking.' })
  vi.advanceTimersByTime(QUIET.first - 1)
  reply({ outcome: 'answered', messages: [] })
  expect(await next()).toEqual({ type: 'done', outcome: 'answered' })
  // Nothing after the turn ends.
  vi.advanceTimersByTime(QUIET.first * 10)
  expect(await next()).toBeUndefined()
})

test('while quiet, says which tool it is still using, until it speaks again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { app, running } = playedRoom()
  const next = await reader(
    await app.request('/', turn({ familiar: 1, text: 'Hi', requestId: 'a' })),
  )

  await running(0, said('Turning it on.', 'mcp__home-assistant__HassTurnOn'))
  expect(await next()).toEqual({ type: 'say', text: 'Turning it on.' })
  expect(await next()).toMatchObject({ type: 'tool' })
  vi.advanceTimersByTime(QUIET.first)
  expect(await next()).toEqual({
    type: 'ack',
    text: 'Still working with home assistant.',
  })

  // Once it speaks again, the tool's done with.
  await running(1, 'It is on. Checking')
  expect(await next()).toEqual({ type: 'say', text: 'It is on.' })
  vi.advanceTimersByTime(QUIET.first)
  expect(PROGRESS).toContain(((await next()) as { text: string }).text)
})

test('a question ends the spoken turn, leaving it to answer in the app', async () => {
  const { app, running } = playedRoom()
  const next = await reader(
    await app.request('/', turn({ familiar: 1, text: 'Hi', requestId: 'a' })),
  )
  await running(0, '', { questions: [{ id: 'q', kind: 'tool' }] })
  expect(await next()).toEqual({
    type: 'say',
    text: 'GLaDOS has a question for you in the app.',
  })
  expect(await next()).toEqual({ type: 'done', outcome: 'question' })
})

test('a failed or stopped reply is said as such', async () => {
  for (const [outcome, text] of [
    ['failed', "GLaDOS couldn't answer that."],
    ['stopped', 'GLaDOS was stopped.'],
  ] as const) {
    const { app, reply } = playedRoom()
    const next = await reader(
      await app.request('/', turn({ familiar: 1, text: 'Hi', requestId: 'a' })),
    )
    reply({ outcome })
    expect(await next()).toEqual({ type: 'say', text })
    expect(await next()).toEqual({ type: 'done', outcome })
  }
})

test('a chat stays open after each answer until words end it or a turn goes wrong', async () => {
  const take = async (
    chatting: boolean,
    chat: boolean,
    outcome: 'answered' | 'failed' = 'answered',
  ) => {
    const heard: boolean[] = []
    const { app, notes, reply } = playedRoom(
      async (_text, _familiars, usual, chatting) => {
        heard.push(chatting)
        return { familiar: usual, kind: 'chat', chat }
      },
    )
    const response = await app.request(
      '/',
      turn({ familiar: 1, text: 'Hi', requestId: 'a', chat: chatting }),
    )
    reply({ outcome })
    const all = await lines(response)
    expect(heard).toEqual([chatting])
    const ack = (all[1] as { text: string }).text
    return { ack, note: notes[0], done: all.at(-1) }
  }

  // Opened, then carried on.
  for (const chatting of [false, true]) {
    const { ack, note, done } = await take(chatting, true)
    expect(ACKNOWLEDGMENTS.chat).toContain(ack)
    expect(note).toBe(spokenNote(ack, undefined, 'open'))
    expect(done).toEqual({ type: 'done', outcome: 'answered', chat: true })
  }

  // Ended, and told so, with an acknowledgment to match.
  const ended = await take(true, false)
  expect(FAREWELLS).toContain(ended.ack)
  expect(ended.note).toBe(spokenNote(ended.ack, undefined, 'ended'))
  expect(ended.done).toEqual({ type: 'done', outcome: 'answered' })

  expect((await take(true, true, 'failed')).done).toEqual({
    type: 'done',
    outcome: 'failed',
  })
})

test("a message passed on is followed into the other Familiar's reply, for spoken words that answer the first", async () => {
  const workspace = await openWorkspace({
    storage: new MemoryStorage(),
    allowRoomTools: () => true,
    models: scriptedModels((request) => {
      if (request.type === 'tool-result') {
        return fauxAssistantMessage('Passing you to Printy.')
      }
      if (request.type !== 'message') {
        return fauxAssistantMessage('Done.')
      }
      if (request.familiar === 'Printy') {
        notes.push(request.note)
        return fauxAssistantMessage('Ten minutes left. Anything else?')
      }
      return request.text.startsWith('Yes')
        ? fauxAssistantMessage(
            fauxToolCall('forward_message', {
              familiar: 'Printy',
              quote: 'print going',
            }),
            { stopReason: 'toolUse' },
          )
        : fauxAssistantMessage('Shall I pass that on to Printy?')
    }),
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    codemodeSandbox: new CodemodeSandbox(),
  })
  onTestFinished(() => workspace.dismiss())
  const notes: (string | undefined)[] = []
  const glados = await workspace.familiars.create({ name: 'GLaDOS' })
  const printy = await workspace.familiars.create({ name: 'Printy' })
  const heard: (string | undefined)[] = []
  const displays = openDisplays()
  displays.save('tv', { name: 'Kitchen TV', location: 'Living Kitchen' })
  displays.save('hall', { name: 'Hall Show', location: 'Hall' })
  const seen: DisplayView[] = []
  displays.watch('tv', (state) => {
    if (state.kind === 'added') {
      seen.push(state.display.view)
    }
  })
  const app = voiceTurnRoutes({
    workspace,
    displays,
    person: AIDAN,
    understand: async (_text, _familiars, usual, chatting, asked) => {
      heard.push(asked)
      return { familiar: usual, kind: 'chat', chat: chatting }
    },
  })
  const speak = async (text: string, more: object = {}) =>
    lines(
      await app.request(
        '/',
        turn({ familiar: glados.id, text, requestId: text, ...more }),
      ),
    )

  const on = (familiar: number): DisplayView => ({
    kind: 'familiar',
    familiar,
    computer: null,
  })

  // Nowhere, or nowhere with a display, turns none.
  await speak('How is my print going?')
  await speak('And now?', { location: 'Bathroom' })
  expect(seen).toEqual([{ kind: 'home' }])
  const all = await speak('Yes, send it to Printy', {
    chat: true,
    location: ' living kitchen',
  })
  // Only an answer is judged by what it answers.
  expect(heard).toEqual([
    undefined,
    undefined,
    'Shall I pass that on to Printy?',
  ])
  expect(all.filter(({ type }) => type !== 'ack')).toEqual([
    { type: 'familiar', id: glados.id, name: 'GLaDOS' },
    { type: 'tool', id: expect.any(String), name: 'forward_message' },
    { type: 'say', text: 'Passing you to Printy.' },
    { type: 'familiar', id: printy.id, name: 'Printy' },
    { type: 'say', text: 'Ten minutes left.' },
    { type: 'say', text: 'Anything else?' },
    { type: 'done', outcome: 'answered', chat: true },
  ])
  // Printy knows it's read aloud, in a chat.
  expect(notes).toEqual([expect.stringContaining('back-and-forth')])
  // The display there follows, and is named to both.
  expect(seen.slice(1)).toMatchObject([on(glados.id), on(printy.id)])
  expect(notes[0]).toContain('Displays there: Kitchen TV. ')

  await speak('Thanks', { answering: true })
  expect(heard.at(-1)).toBe('Passing you to Printy.')

  // One already on whoever answers keeps their computer there.
  const browser = { ...on(glados.id), computer: 'browser' } as DisplayView
  displays.show('tv', browser)
  await speak('Thanks again', { location: 'Living kitchen' })
  expect(seen.at(-1)).toEqual(browser)

  // Words that name no one are for whoever's on the open displays there, and
  // for the device's own Familiar if those disagree. One on Home has no say.
  const answers = async (text: string, more: object = {}) =>
    (await speak(text, { location: 'Living kitchen', ...more }))[0]
  displays.save('hall', { name: 'Kitchen Show', location: 'Living Kitchen' })
  displays.show('tv', on(printy.id))
  expect(await answers('Hello')).toMatchObject({ name: 'Printy' })
  displays.watch('hall', () => {})
  displays.show('hall', { kind: 'home' })
  expect(await answers('Hello again')).toMatchObject({ name: 'Printy' })
  displays.show('hall', on(glados.id))
  expect(await answers('Which of you?')).toMatchObject({ name: 'GLaDOS' })

  // An answer is for who it answers, whoever's on screen.
  displays.show('tv', on(printy.id))
  displays.show('hall', on(printy.id))
  expect(await answers('No', { answering: true })).toMatchObject({
    name: 'GLaDOS',
  })
})
