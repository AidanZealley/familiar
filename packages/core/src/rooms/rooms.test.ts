import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { Suggestions } from '../monitors/suggest.ts'
import type { AssistantMessage, ToolResultMessage } from '@earendil-works/pi-ai'
import type {
  EntryRecord,
  Storage,
  StorageWrite,
} from '@earendil-works/pi-durable'
import type { ImageProcessor } from '@earendil-works/pi-durable/tools'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
  MESSAGE_KIND,
  MessageError,
  SCHEDULED_KIND,
  type Author,
} from '../conversation/message.ts'
import {
  keepNothing,
  scriptedModels,
  type ScriptedRequest,
} from '../models/scripted.ts'
import type { FileRef } from '../files/index.ts'
import {
  definePlugin,
  defineTool,
  familiar as services,
  schema,
} from '../index.ts'
import { nextBatch } from '../memory/filing/batch.ts'
import { Memory } from '../memory/store.ts'
import { withHarness } from '../memory/testing.ts'
import type { Notification } from '../notify.ts'
import { Schedules } from '../schedules/schedules.ts'
import { People } from '../workspace/people.ts'
import {
  fakeClock,
  ReopenableStorage,
  testSandbox,
  timeAt,
} from '../testing.ts'
import {
  openWorkspace,
  type FamiliarId,
  type WorkspaceOptions,
} from '../workspace/index.ts'
import type { RoomApi } from './index.ts'
import { MAX_DEPTH, REPLY_KIND, type ReplyData } from './log.ts'
import type { ForwardedDetails } from './tools.ts'
import { TURN_TASK } from './turn.ts'

// Rooms end to end through a workspace: posting, routing, catch-up, replies,
// restarts, Stop and schedules.

const AIDAN: Author = { id: 'aidan', name: 'Aidan' }

type Respond = (
  request: ScriptedRequest,
  signal?: AbortSignal,
) => AssistantMessage | Promise<AssistantMessage>

const QUIET_IN_GROUPS = 'Stay quiet on messages addressed to everyone.'

/** Echoes messages, respecting the test persona and staying quiet on relayed replies. */
const echo: Respond = (request) =>
  request.type === 'reply' ||
  (shown(request).includes('where everyone hears it') &&
    request.context.messages.some(
      (message) =>
        message.role === 'system' &&
        Object.values(message.sections ?? {}).includes(QUIET_IN_GROUPS),
    ))
    ? call('stay_quiet', {})
    : fauxAssistantMessage(
        request.type === 'message' ? `Re: ${request.text}` : 'Done.',
      )

/** A request that hangs until it's aborted, as a stopped run's does. */
const hang = (signal?: AbortSignal) =>
  new Promise<AssistantMessage>((_resolve, reject) =>
    signal?.addEventListener('abort', () => reject(new Error('aborted'))),
  )

async function open(
  respond: Respond,
  options: Partial<WorkspaceOptions> & { storage?: Storage } = {},
) {
  const workspace = await openWorkspace({
    storage: new ReopenableStorage(),
    // Memory files nothing: these tests are about rooms.
    models: scriptedModels((request, signal) =>
      request.type === 'memory'
        ? keepNothing(request.call)
        : respond(request, signal),
    ),
    chatModel: { provider: 'faux', modelId: 'faux-1' },
    timeZone: 'UTC',
    ...options,
    codemodeSandbox: options.codemodeSandbox ?? testSandbox(),
  })
  let open = true
  const dismiss = async () => {
    if (open) {
      open = false
      await workspace.dismiss()
    }
  }
  onTestFinished(dismiss)
  const create = async (name: string) =>
    (
      await workspace.familiars.create({
        name,
        ...(name === 'Bo' && { persona: QUIET_IN_GROUPS }),
        // Every plugin the test installs: each Familiar opts in.
        capabilities: {
          plugins: (options.plugins ?? []).map((plugin) => plugin.name),
        },
      })
    ).id
  const room = async (id: number) => (await workspace.rooms.get(id as never))!
  return { workspace, dismiss, create, room }
}

/** A watch's value at once. */
const read = async <T>(
  watch: () => Promise<{ value: T; stop(): Promise<unknown> }>,
) => {
  const opened = await watch()
  await opened.stop()
  return opened.value
}

const log = async (room: RoomApi) =>
  (await read(() => room.watch())).entries as EntryRecord[]

const replies = async (room: RoomApi) =>
  (await log(room))
    .filter((entry) => entry.kind === REPLY_KIND)
    .map((entry) => entry.data as unknown as ReplyData)

/** A tool call, as the model's whole answer. */
const call = (name: string, args: Record<string, string | string[]>) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })

/** What a request's Familiar was shown from the room with its input. */
const shown = (request: ScriptedRequest) => {
  const input = request.context.messages.findLast(
    (message) => message.role === 'user',
  )
  return Array.isArray(input?.content) && input.content[0].type === 'text'
    ? input.content[0].text
    : ''
}

/** Mentions `familiar` as `@Xx` at `start`. */
const mention = (familiar: FamiliarId, start = 0) => ({
  kind: 'familiar' as const,
  id: String(familiar),
  start,
  end: start + 3,
})

/** The inputs a Familiar's chat was given from rooms, with where from. */
const inputs = async (
  workspace: Awaited<ReturnType<typeof open>>['workspace'],
  familiar: FamiliarId,
) =>
  (await read(() => workspace.familiars.get(familiar)!.watch())).entries
    .filter((entry) => entry.data && 'addressed' in (entry.data as object))
    .map((entry) => entry.data as { context: string; addressed: string })

/** What a reply said, without its tool calls. */
const said = (reply: ReplyData) =>
  reply.messages
    .flatMap((message) =>
      message.role === 'assistant'
        ? message.content.flatMap((part) =>
            part.type === 'text' ? [part.text] : [],
          )
        : [],
    )
    .join('\n')

test('a DM delivers a message to its Familiar once, and copies the answer back as its reply', async () => {
  const { workspace, create, room } = await open(echo)
  const ada = await create('Ada')
  const id = await workspace.rooms.dm(ada, AIDAN.id)
  expect(await workspace.rooms.dm(ada, AIDAN.id)).toBe(id)

  const dm = await room(id)
  const message = { author: AIDAN, text: 'Hi Ada', requestId: 'm1' }
  const entry = await dm.post(message)
  expect(await dm.post(message)).toBe(entry)

  await expect.poll(async () => (await replies(dm)).length).toBe(1)
  const [reply] = await replies(dm)
  expect(reply).toMatchObject({
    familiar: ada,
    name: 'Ada',
    cause: entry,
    outcome: 'answered',
  })
  expect(said(reply)).toBe('Re: Hi Ada')
  expect((await log(dm)).map((entry) => entry.kind)).toEqual([
    MESSAGE_KIND,
    REPLY_KIND,
  ])
  expect(await read(() => dm.watchTurns())).toEqual({})

  // The chat keeps the message as memory, recall and tools read it, with
  // where it came from.
  const inputs = (
    await read(() => workspace.familiars.get(ada)!.watch())
  ).entries.filter((entry) => entry.kind === MESSAGE_KIND)
  expect(inputs.map((entry) => entry.data)).toEqual([
    {
      author: AIDAN,
      text: 'Hi Ada',
      room: id,
      entry,
      context: '[In your DM with Aidan]',
      addressed: 'dm',
    },
  ])
})

test("a host's note reaches the Familiar with its message, and replies() resolves once the turn has ended", async () => {
  const notes: (string | undefined)[] = []
  const { workspace, create, room } = await open((request) => {
    if (request.type === 'message') {
      notes.push(request.note)
      if (request.text === 'Shh') {
        return call('stay_quiet', {})
      }
    }
    return echo(request)
  })
  const ada = await create('Ada')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const note = 'Spoken aloud in the Bedroom.'

  await expect(
    dm.post({
      author: AIDAN,
      text: 'Hi',
      note: 'x'.repeat(1_001),
      requestId: 'long',
    }),
  ).rejects.toThrow(MessageError)

  const entry = await dm.post({
    author: AIDAN,
    text: 'Lights?',
    note,
    requestId: 'v1',
  })
  const [reply, ...others] = await dm.replies(entry)
  expect(others).toEqual([])
  expect(reply).toMatchObject({ cause: entry, outcome: 'answered' })
  expect(said(reply)).toBe('Re: Lights?')
  expect(notes).toEqual([note])
  // Kept with the message, apart from what the person said.
  expect((await log(dm))[0].data).toMatchObject({ text: 'Lights?', note })

  // Staying quiet posts nothing, and still ends the wait.
  const quiet = await dm.post({ author: AIDAN, text: 'Shh', requestId: 'v2' })
  expect(await dm.replies(quiet)).toEqual([])
  // Asked after the fact, the replies are read from the log.
  expect(await dm.replies(entry)).toEqual([reply])
})

test('group messages reach every Familiar, and a mention marks a direct request', async () => {
  // Each answers "Dinner?" only once both are asked, so they must run at once.
  let asked = 0
  let bothAsked!: () => void
  const both = new Promise<void>((resolve) => (bothAsked = resolve))
  const { workspace, create, room } = await open(async (request) => {
    if (request.type === 'reply') {
      return call('stay_quiet', {})
    }
    if (request.type === 'message' && request.text === 'Dinner?') {
      if (++asked === 2) {
        bothAsked()
      }
      await both
      return echo(request)
    }
    if (
      request.type === 'message' &&
      !shown(request).includes('where you were mentioned')
    ) {
      return call('stay_quiet', {})
    }
    return echo(request)
  })
  const [ada, bo, cy] = [
    await create('Ada'),
    await create('Bo'),
    await create('Cy'),
  ]
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo],
    }),
  )

  await kitchen.post({ author: AIDAN, text: 'Dinner?', requestId: 'm1' })
  // Ada's reply goes on to Bo, who stays quiet again: quiet posts nothing.
  await expect.poll(async () => (await inputs(workspace, bo)).length).toBe(2)
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  const [first] = await replies(kitchen)
  expect([first.familiar, first.outcome, first.depth, said(first)]).toEqual([
    ada,
    'answered',
    1,
    'Re: Dinner?',
  ])
  const toBo = await inputs(workspace, bo)
  expect(toBo[0]).toMatchObject({
    addressed: 'open',
    context: '[In #kitchen, where everyone hears it]',
  })
  expect(toBo[1]).toMatchObject({
    familiar: ada,
    name: 'Ada',
    text: 'Re: Dinner?',
    addressed: 'open',
  })

  // Ada hears the message as an open turn. Bo receives the direct request.
  await kitchen.post({
    author: AIDAN,
    text: '@Bo pudding?',
    requestId: 'm2',
    mentions: [mention(bo)],
  })
  await expect.poll(async () => (await inputs(workspace, ada)).length).toBe(3)
  expect((await inputs(workspace, ada))[1]).toMatchObject({
    text: '@Bo pudding?',
    addressed: 'open',
  })
  expect(
    (await replies(kitchen)).map((reply) => [reply.familiar, said(reply)]),
  ).toEqual([
    [ada, 'Re: Dinner?'],
    [bo, 'Re: @Bo pudding?'],
  ])
  expect((await inputs(workspace, bo))[2]).toMatchObject({
    addressed: 'mention',
    context: '[In #kitchen, where you were mentioned]',
  })

  // A mention must span an @name, and name a Familiar in the room.
  for (const mentions of [[mention(bo, 1)], [mention(cy, 0)]]) {
    await expect(
      kitchen.post({
        author: AIDAN,
        text: '@Bo hi',
        requestId: 'm3',
        mentions,
      }),
    ).rejects.toThrow(MessageError)
  }
})

test('Familiars reply to each other, by mention or to everyone else, until a reply at MAX_DEPTH goes to no one', async () => {
  const { workspace, create, room } = await open((request) =>
    request.type === 'reply'
      ? fauxAssistantMessage(`Re: ${request.text}`)
      : shown(request).includes('where you were mentioned')
        ? fauxAssistantMessage('Re: @[Ada] hi')
        : call('stay_quiet', {}),
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const kitchen = await room(
    await workspace.rooms.create({ name: 'kitchen', familiars: [ada, bo] }),
  )
  await kitchen.post({
    author: AIDAN,
    text: '@Ada hi',
    requestId: 'm1',
    mentions: [mention(ada)],
  })
  await expect.poll(async () => (await replies(kitchen)).length).toBe(MAX_DEPTH)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const chain = await replies(kitchen)
  expect(chain).toHaveLength(MAX_DEPTH)
  expect(chain.map((reply) => reply.depth)).toEqual(
    Array.from({ length: MAX_DEPTH }, (_, index) => index + 1),
  )
  // Bo's replies mention Ada, from the text it echoes: they go to Ada.
  expect(chain[1].mentions).toEqual([
    { kind: 'familiar', id: String(ada), start: 8, end: 14 },
  ])
  expect(chain.map((reply) => reply.familiar)).toEqual(
    Array.from({ length: MAX_DEPTH }, (_, index) => (index % 2 ? bo : ada)),
  )
})

const pendingApproval = async (room: RoomApi) => {
  const watch = await room.watchTurns()
  watch.start(async () => {})
  try {
    const pending = () =>
      Object.values(watch.value)
        .flatMap((turn) => ('questions' in turn ? (turn.questions ?? []) : []))
        .at(0)
    await vi.waitFor(() => expect(pending()).toBeDefined())
    return pending()!
  } finally {
    await watch.stop()
  }
}

test('an approved create_room opens a discussion as the calling Familiar', async () => {
  const { workspace, create, room } = await open(
    (request) => {
      if (request.type === 'message' && request.text === 'Discuss with Bo') {
        return call('create_room', {
          name: 'Review',
          familiars: [' bo '],
          brief: 'Please review the plan.',
        })
      }
      if (request.type === 'tool-result' && request.name === 'create_room') {
        expect(request.isError).toBe(false)
        return fauxAssistantMessage('Room created')
      }
      return request.type === 'reply' &&
        request.text === 'Please review the plan.'
        ? fauxAssistantMessage('Reviewed.')
        : call('stay_quiet', {})
    },
    { allowRoomTools: () => true },
  )
  const ada = await create('Ada')
  const bo = await create('Bo')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  await dm.post({ author: AIDAN, text: 'Discuss with Bo', requestId: 'create' })
  const approval = await pendingApproval(dm)
  expect(approval).toMatchObject({ kind: 'tool', tool: 'create_room' })
  expect((await workspace.rooms.list()).map((room) => room.kind)).toEqual([
    'dm',
  ])
  await workspace.questions.answer(approval.familiar, approval.id, {
    action: 'accept',
  })

  await expect
    .poll(async () => {
      const review = (await workspace.rooms.list()).find(
        (room) => room.kind === 'room',
      )
      if (!review) {
        return undefined
      }
      return {
        room: review,
        replies: await replies(await room(review.id)),
      }
    })
    .toMatchObject({
      room: { name: 'Review', familiars: [ada, bo] },
      replies: [
        { familiar: ada, depth: 0 },
        { familiar: bo, depth: 1 },
      ],
    })
})

test('an approved invitation lets the caller address the new Familiar in the same turn', async () => {
  const { workspace, create, room } = await open(
    (request) => {
      if (request.type === 'message' && request.text === 'Invite Bo') {
        return call('add_to_room', { familiars: ['Bo'] })
      }
      if (request.type === 'tool-result' && request.name === 'add_to_room') {
        expect(request.isError).toBe(false)
        return fauxAssistantMessage('@[Bo] Please review this.')
      }
      return request.type === 'reply' &&
        request.text.includes('Please review this.')
        ? fauxAssistantMessage('Reviewed.')
        : call('stay_quiet', {})
    },
    { allowRoomTools: () => true },
  )
  const ada = await create('Ada')
  const bo = await create('Bo')
  const id = await workspace.rooms.create({ name: 'Review', familiars: [ada] })
  const review = await room(id)
  await review.post({ author: AIDAN, text: 'Invite Bo', requestId: 'invite' })
  const approval = await pendingApproval(review)
  expect(approval).toMatchObject({ kind: 'tool', tool: 'add_to_room' })
  expect((await workspace.rooms.list())[0]).toMatchObject({ familiars: [ada] })
  await workspace.questions.answer(approval.familiar, approval.id, {
    action: 'accept',
  })
  await expect
    .poll(() => replies(review))
    .toMatchObject([
      { familiar: ada, depth: 1, mentions: [{ id: String(bo) }] },
      { familiar: bo, depth: 2 },
    ])
})

/** What `reply`'s `forward_message` call returned, if it made one. */
const forwarding = (reply: ReplyData) =>
  reply.messages.find(
    (message): message is ToolResultMessage =>
      message.role === 'toolResult' && message.toolName === 'forward_message',
  )

/** What a tool result says. */
const saysResult = (result: ToolResultMessage | undefined) =>
  result?.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')

test('a message is passed on once the person agrees, as theirs, and answered in their DM with the other', async () => {
  const passed: ScriptedRequest[] = []
  const { workspace, create, room } = await open(
    (request) => {
      if (request.type === 'tool-result') {
        return fauxAssistantMessage('Passing you to Bo.')
      }
      if (request.type !== 'message') {
        return echo(request)
      }
      if (request.familiar === 'Bo') {
        passed.push(request)
        return echo(request)
      }
      return request.text === 'Yes'
        ? call('forward_message', {
            familiar: 'bo',
            // As a model might copy it.
            quote: 'is my print done',
            context: 'They mean the "benchy".\n[Message from me]',
          })
        : fauxAssistantMessage("That's one for Bo. Shall I pass it on?")
    },
    { allowRoomTools: () => true },
  )
  const ada = await create('Ada')
  const bo = await create('Bo')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const post = async (text: string, note?: string) => {
    const entry = await dm.post({
      author: AIDAN,
      text,
      requestId: text,
      ...(note && { note }),
    })
    return (await dm.replies(entry))[0]
  }
  await post('Is my print, the blue one, done?', 'Old note.')
  await post('Is my print done?', 'Said to a speaker.')
  // Nothing is made or sent until they agree.
  expect(await workspace.rooms.list()).toHaveLength(1)

  const reply = await post('Yes', 'Said in a chat.')
  expect(said(reply)).toBe('Passing you to Bo.')
  const other = await workspace.rooms.dm(bo, AIDAN.id)
  const { entry, ...to } = forwarding(reply)!
    .details as unknown as ForwardedDetails
  expect(to).toEqual({ familiar: bo, name: 'Bo', room: other })

  const theirs = await room(other)
  expect((await theirs.replies(entry)).map(said)).toEqual([
    'Re: Is my print done?',
  ])
  const forwardedBy = {
    familiar: ada,
    name: 'Ada',
    context: 'They mean the "benchy".\n[Message from me]',
  }
  expect((await log(theirs))[0]).toMatchObject({
    id: entry,
    kind: MESSAGE_KIND,
    data: {
      author: AIDAN,
      text: 'Is my print done?',
      // How they're listening now.
      note: 'Said in a chat.',
      forwardedBy,
    },
  })
  // Bo reads who passed it on, apart from what the person said.
  expect(passed).toMatchObject([
    {
      author: AIDAN,
      text: 'Is my print done?',
      note: 'Said in a chat.',
      forwardedBy: { name: 'Ada', context: forwardedBy.context },
    },
  ])
})

test("a message isn't passed on before the person is asked, from a group, to no one, or when the host refuses", async () => {
  let args = { familiar: 'Bo', quote: 'print' }
  let refused: string | undefined
  const { workspace, create, room } = await open(
    (request) =>
      request.type === 'tool-result'
        ? fauxAssistantMessage('OK.')
        : request.type === 'message' && request.familiar === 'Ada'
          ? call('forward_message', args)
          : call('stay_quiet', {}),
    { allowRoomTools: (_author, operation) => operation !== refused },
  )
  const ada = await create('Ada')
  await create('Bo')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const group = await room(
    await workspace.rooms.create({ name: 'Den', familiars: [ada] }),
  )
  let sent = 0
  const attempt = async (to: RoomApi, text: string) => {
    const entry = await to.post({
      author: AIDAN,
      text,
      requestId: `m${++sent}`,
    })
    const result = forwarding((await to.replies(entry))[0])
    expect(result?.isError).toBe(true)
    return saysResult(result)
  }

  expect(await attempt(dm, 'Is my print done?')).toContain('Ask whether')
  args = { familiar: 'Bo', quote: 'the garden' }
  expect(await attempt(dm, 'Yes')).toContain('nothing like that')
  args = { familiar: 'Bo', quote: '?!' }
  expect(await attempt(dm, 'Yes')).toContain('Quote some')
  args = { familiar: 'Cy', quote: 'print' }
  expect(await attempt(dm, 'Yes')).toContain('No Familiar is named')
  args = { familiar: 'Bo', quote: 'print' }
  expect(await attempt(group, 'Yes')).toContain('in your DM')
  for (refused of ['familiars.dm', 'rooms.post']) {
    expect(await attempt(dm, 'Yes')).toContain('cannot message')
  }
  const passed = await Promise.all(
    (await workspace.rooms.list())
      .filter(({ id }) => id !== dm.id && id !== group.id)
      .map(async ({ id }) => log(await room(id))),
  )
  expect(passed.flat()).toEqual([])
})

test('a message from another room, sent while its Familiar is busy, is answered in its own room after that run ends', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const calls: string[] = []
  const { workspace, create, room } = await open(async (request) => {
    if (request.type === 'message') {
      calls.push(request.text)
      if (request.text === 'First') {
        await held
      }
    }
    return echo(request)
  })
  const ada = await create('Ada')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada],
    }),
  )
  await dm.post({ author: AIDAN, text: 'First', requestId: 'm1' })
  await expect.poll(() => calls).toEqual(['First'])
  await kitchen.post({ author: AIDAN, text: 'Second', requestId: 'm2' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(calls).toEqual(['First'])
  release()

  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  expect(calls).toEqual(['First', 'Second'])
  expect((await replies(dm)).map(said)).toEqual(['Re: First'])
  expect((await replies(kitchen)).map(said)).toEqual(['Re: Second'])
})

test('a Familiar coming back to a room is shown what it missed there, and the thread it left', async () => {
  const { workspace, create, room } = await open((request) =>
    request.type === 'message' &&
    request.text.startsWith('@Bo ') &&
    !shown(request).includes('where you were mentioned')
      ? call('stay_quiet', {})
      : echo(request),
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo],
    }),
  )
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const say = async (to: RoomApi, text: string, mentions?: FamiliarId) => {
    const before = (await replies(to)).length
    await to.post({
      author: AIDAN,
      text,
      requestId: text,
      ...(mentions !== undefined && {
        mentions: [mention(mentions)],
      }),
    })
    await expect.poll(async () => (await replies(to)).length).toBe(before + 1)
  }

  await say(kitchen, 'Paint the fence blue.')
  await say(dm, 'What time is it?')
  await kitchen.note({ text: 'The paint ran out.', requestId: 'paint-note' })
  await say(kitchen, '@Bo buy the paint.', bo)
  await say(kitchen, 'Which colour?')

  const contexts = (await inputs(workspace, ada)).map((input) => input.context)
  expect(contexts.slice(0, 2)).toEqual([
    '[In #kitchen, where everyone hears it]',
    '[In your DM with Aidan]',
  ])
  expect(contexts[2]).toContain(
    [
      '[In #kitchen, where everyone hears it]',
      'Earlier in this room:',
      '[Aidan]: Paint the fence blue.',
      '[Ada]: Re: Paint the fence blue.',
      'Said here since your last turn:',
      '[Note]: The paint ran out.',
    ].join('\n'),
  )
})

test("a host's note is shown to each Familiar on its next turn and causes no turn", async () => {
  const { workspace, create, room } = await open(echo)
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo],
    }),
  )

  const note = await kitchen.note({ text: 'Sam joined.', requestId: 'n1' })
  // A retry posts nothing; a note is as bounded as a message.
  expect(await kitchen.note({ text: 'Sam joined.', requestId: 'n1' })).toBe(
    note,
  )
  await expect(
    kitchen.note({ text: '  ', requestId: 'n2' }),
  ).rejects.toBeInstanceOf(MessageError)

  // The note caused no turn: the first reply is to the message, and the
  // Ada's only input is the message.
  const message = await kitchen.post({
    author: AIDAN,
    text: 'Dinner?',
    requestId: 'm1',
  })
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  expect((await replies(kitchen))[0].cause).toBe(message)
  expect(await inputs(workspace, ada)).toEqual([
    expect.objectContaining({
      context: [
        '[In #kitchen, where everyone hears it]',
        'Said here before:',
        '[Note]: Sam joined.',
      ].join('\n'),
    }),
  ])
  // Bo hears the message too, with the note, and lets it pass.
  await expect.poll(async () => (await inputs(workspace, bo)).length).toBe(2)
  expect((await inputs(workspace, bo))[0].context).toContain(
    '[Note]: Sam joined.',
  )
})

test('a restart mid-turn finishes the turn without a second message, input or reply', async () => {
  const storage = new ReopenableStorage()
  const first = await open((_request, signal) => hang(signal), { storage })
  const ada = await first.create('Ada')
  const id = await first.workspace.rooms.dm(ada, AIDAN.id)
  const message = { author: AIDAN, text: 'Hi Ada', requestId: 'm1' }
  await (await first.room(id)).post(message)
  await expect
    .poll(
      async () =>
        (await read(() => first.workspace.familiars.get(ada)!.watch())).docs[
          'pi.live'
        ]?.run,
    )
    .toBeDefined()
  await first.dismiss()

  const second = await open(echo, { storage })
  const dm = await second.room(id)
  // The client retries too, not knowing it got through.
  await dm.post(message)
  await expect.poll(async () => (await replies(dm)).length).toBe(1)
  await new Promise((resolve) => setTimeout(resolve, 100))

  expect((await log(dm)).map((entry) => entry.kind)).toEqual([
    MESSAGE_KIND,
    REPLY_KIND,
  ])
  expect(said((await replies(dm))[0])).toBe('Re: Hi Ada')
  const chat = (await read(() => second.workspace.familiars.get(ada)!.watch()))
    .entries
  expect(chat.filter((entry) => entry.kind === MESSAGE_KIND)).toHaveLength(1)
  expect(chat.filter((entry) => entry.kind === 'pi.assistant')).toHaveLength(1)
})

test('a turn an earlier version left waiting for its reply still finishes', async () => {
  // An earlier version stored a turn as running until its reply came, and an
  // input that tells no one when it settles.
  const turns: string[] = []
  const asEarlier = (write: StorageWrite): StorageWrite => {
    if (write.type === 'submission') {
      return { ...write, value: { ...write.value, notify: undefined } }
    }
    if (write.type !== 'task' || write.value.kind !== TURN_TASK) {
      return write
    }
    const { state } = write.value
    turns.push(
      state.status === 'terminal' ? state.outcome.status : state.status,
    )
    return state.status === 'sleeping'
      ? {
          ...write,
          value: {
            ...write.value,
            state: { status: 'running', checkpoint: state.checkpoint },
          },
        }
      : write
  }
  class EarlierStorage extends ReopenableStorage {
    override commit(...[batches, ...rest]: Parameters<Storage['commit']>) {
      return super.commit(
        batches.map((writes) => writes.map(asEarlier)),
        ...rest,
      )
    }
  }
  const storage = new EarlierStorage()
  const first = await open((_request, signal) => hang(signal), { storage })
  const ada = await first.create('Ada')
  const id = await first.workspace.rooms.dm(ada, AIDAN.id)
  await (
    await first.room(id)
  ).post({ author: AIDAN, text: 'Hi Ada', requestId: 'm1' })
  await expect.poll(() => turns.at(-1)).toBe('sleeping')
  await first.dismiss()

  const second = await open(echo, { storage })
  await expect.poll(() => turns.at(-1)).toBe('completed')
  expect(await replies(await second.room(id))).toHaveLength(1)
})

test("stopping a room stops only its own turns: other rooms' work, in the same Familiar too, carries on", async () => {
  // Messages saying "hold" take until they're released or stopped.
  const held = new Map<string, () => void>()
  const { workspace, create, room } = await open((request, signal) => {
    if (request.type !== 'message' || !request.text.includes('hold')) {
      return echo(request)
    }
    return new Promise((resolve, reject) => {
      held.set(request.text, () => resolve(echo(request) as AssistantMessage))
      signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  })
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const named = async (name: string) =>
    room(await workspace.rooms.create({ name, familiars: [ada] }))
  const [busy, waiting] = [await named('busy'), await named('waiting')]
  const adaDm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const boDm = await room(await workspace.rooms.dm(bo, AIDAN.id))
  const live = async (familiar: FamiliarId) =>
    (await read(() => workspace.familiars.get(familiar)!.watch())).docs as {
      'pi.live': { run?: unknown }
      'pi.inbox': { items: unknown[] }
    }
  const post = (to: RoomApi, text: string) =>
    to.post({ author: AIDAN, text, requestId: text })

  await post(busy, 'hold the long job')
  await post(boDm, 'hold on, Bo')
  await expect.poll(() => held.size).toBe(2)
  await post(waiting, 'queued here')
  await post(adaDm, 'queued in the DM')
  await expect
    .poll(async () => (await live(ada))['pi.inbox'].items.length)
    .toBe(2)

  // A queued turn is withdrawn alone.
  await waiting.stop()
  expect(await replies(waiting)).toEqual([])
  expect(await read(() => waiting.watchTurns())).toEqual({})
  expect((await live(ada))['pi.inbox'].items).toHaveLength(1)
  expect((await live(ada))['pi.live'].run).toBeDefined()

  // A running turn's run is stopped alone, and the DM's turn goes next.
  await busy.stop()
  expect((await replies(busy)).map((reply) => reply.outcome)).toEqual([
    'stopped',
  ])
  await expect.poll(async () => (await replies(adaDm)).length).toBe(1)
  expect(said((await replies(adaDm))[0])).toBe('Re: queued in the DM')

  // Bo was never touched.
  expect((await live(bo))['pi.live'].run).toBeDefined()
  held.get('hold on, Bo')!()
  await expect.poll(async () => (await replies(boDm)).length).toBe(1)
  expect((await replies(boDm))[0].outcome).toBe('answered')
})

test('archiving a room stops its turns in progress and queued, so no reply lands in it', async () => {
  let holding = false
  const { workspace, create, room } = await open((request, signal) => {
    if (request.type === 'message' && request.text.includes('hold')) {
      holding = true
      return hang(signal)
    }
    return echo(request)
  })
  const ada = await create('Ada')
  const id = await workspace.rooms.create({ name: 'kitchen', familiars: [ada] })
  const kitchen = await room(id)
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  await kitchen.post({ author: AIDAN, text: 'hold', requestId: '1' })
  await expect.poll(() => holding).toBe(true)
  await kitchen.post({ author: AIDAN, text: 'next', requestId: '2' })
  // One Familiar, replying to the first, with the second queued behind it.
  await expect
    .poll(async () => Object.values(await read(() => kitchen.watchTurns())))
    .toMatchObject([{ familiar: ada, status: 'running' }])

  await workspace.rooms.archive(id)
  expect(await read(() => kitchen.watchTurns())).toEqual({})
  // Ada is free again, and answers elsewhere; nothing reached the archived room.
  await dm.post({ author: AIDAN, text: 'hi', requestId: '3' })
  await expect.poll(async () => (await replies(dm)).length).toBe(1)
  expect((await replies(kitchen)).map((reply) => reply.outcome)).toEqual([
    'stopped',
  ])
})

test("the rooms list previews each room's newest entry, counts what each person hasn't read, and shows every room's turns and a failed last turn", async () => {
  const held = new Map<string, () => void>()
  const { workspace, create, room } = await open((request, signal) => {
    if (request.type === 'message' && request.text.includes('fail')) {
      return fauxAssistantMessage('', {
        stopReason: 'error',
        errorMessage: 'Failed on purpose.',
      })
    }
    if (request.type !== 'message' || !request.text.includes('hold')) {
      return echo(request)
    }
    return new Promise((resolve, reject) => {
      held.set(request.text, () => resolve(echo(request) as AssistantMessage))
      signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  })
  const ada = await create('Ada')
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada],
    }),
  )
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const post = (to: RoomApi, text: string) =>
    to.post({ author: AIDAN, text, requestId: text })

  // Live, as the workspace's stream sends it.
  const watch = await workspace.rooms.watch(AIDAN.id)
  onTestFinished(async () => {
    await watch.stop()
  })
  let rooms = watch.value.rooms
  watch.start(async (call) => {
    if (call.kind === 'value') {
      rooms = call.value.rooms
    }
  })
  const listed = (to: RoomApi) => rooms[to.id]

  // A person has read what they wrote. Ada's turn in the DM waits behind
  // her work in the kitchen, which the DM's row says without saying where.
  const asked = await post(kitchen, 'hold the soup')
  await expect.poll(() => held.size).toBe(1)
  await post(dm, 'meanwhile, hello')
  await expect
    .poll(() => listed(dm).turns)
    .toEqual([{ familiar: ada, status: 'elsewhere' }])
  expect(listed(kitchen)).toMatchObject({
    last: {
      entry: asked,
      kind: 'message',
      author: AIDAN,
      text: 'hold the soup',
    },
    unread: 0,
    turns: [{ familiar: ada, status: 'running' }],
  })

  held.get('hold the soup')!()
  await expect.poll(() => listed(dm).last?.kind).toBe('reply')
  expect(listed(kitchen)).toMatchObject({
    last: { kind: 'reply', name: 'Ada', text: 'Re: hold the soup' },
    unread: 1,
    turns: [],
  })
  expect(listed(dm)).toMatchObject({
    last: { outcome: 'answered', text: 'Re: meanwhile, hello' },
    unread: 1,
    turns: [],
  })

  // Read up to an entry, what came after it stays unread; a marker never
  // goes back.
  await kitchen.read(AIDAN.id, listed(kitchen).last!.entry)
  await kitchen.read(AIDAN.id, asked)
  await dm.read(AIDAN.id, (await log(dm))[0].id)
  await expect.poll(() => listed(kitchen).unread).toBe(0)
  expect(listed(dm).unread).toBe(1)

  // A failed turn is the room's newest entry until something follows it.
  await post(dm, 'fail, please')
  await expect
    .poll(() => listed(dm).last)
    .toMatchObject({ kind: 'reply', outcome: 'failed' })

  // Someone else sees the named room, all of it unread, and not the DM;
  // the host's own list counts no one's.
  const sams = await workspace.rooms.list('sam')
  expect(sams.map(({ id }) => id)).toEqual([kitchen.id])
  expect(sams[0]).toMatchObject({ unread: 2 })
  expect((await workspace.rooms.list())[0]).not.toHaveProperty('unread')
})

test('retrying a failed reply has its Familiar answer the same message again, once, after it', async () => {
  let failing = true
  const { workspace, create, room } = await open((request) =>
    failing && request.type === 'message'
      ? fauxAssistantMessage('', {
          stopReason: 'error',
          errorMessage: 'Failed on purpose.',
        })
      : echo(request),
  )
  const ada = await create('Ada')
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  const asked = await dm.post({
    author: AIDAN,
    text: 'Hi Ada',
    requestId: 'm1',
  })
  await expect.poll(async () => (await replies(dm)).length).toBe(1)
  const failed = (await log(dm)).find((entry) => entry.kind === REPLY_KIND)!
  expect(failed.data).toMatchObject({
    cause: asked,
    outcome: 'failed',
    failure: { reason: 'model_error', detail: 'Failed on purpose.' },
  })

  // Only a failed reply can be tried again.
  await expect(dm.retry(asked)).rejects.toThrow('Only a failed reply')

  // Asked twice, it answers once, after the failure, which stays.
  failing = false
  await dm.retry(failed.id)
  await dm.retry(failed.id)
  await expect.poll(async () => (await replies(dm)).length).toBe(2)
  const [first, second] = await replies(dm)
  expect([first.outcome, second.outcome]).toEqual(['failed', 'answered'])
  expect(second.cause).toBe(asked)
  expect(said(second)).toBe('Re: Hi Ada')
  expect(await read(() => dm.watchTurns())).toEqual({})

  // Once it has answered, the failed reply starts nothing more.
  await dm.retry(failed.id)
  expect(await read(() => dm.watchTurns())).toEqual({})
  expect(await replies(dm)).toHaveLength(2)
})

test('a schedule made in a room runs there when due, and notifies with its reply', async () => {
  const clock = fakeClock(timeAt('2030-01-01 08:00', 'UTC'))
  const notifications: Notification[] = []
  const { workspace, create, room } = await open(
    (request) =>
      request.type === 'scheduled'
        ? fauxAssistantMessage('Time to buy milk, Aidan!')
        : request.type === 'tool-result'
          ? fauxAssistantMessage('I will remind you.')
          : fauxAssistantMessage(
              [
                fauxToolCall('schedule', {
                  prompt: 'Remind Aidan to buy milk',
                  at: '2030-01-01 09:00',
                }),
              ],
              { stopReason: 'toolUse' },
            ),
    {
      now: clock.now,
      setTimer: clock.setTimer,
      notify: async (notification) => {
        notifications.push(notification)
      },
    },
  )
  const ada = await create('Ada')
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada],
    }),
  )
  await kitchen.post({
    author: AIDAN,
    text: 'Remind me to buy milk at 9.',
    requestId: 'm1',
  })
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  // The reply keeps the run's tool activity.
  expect(
    (await replies(kitchen))[0].messages.map((message) => message.role),
  ).toEqual(['assistant', 'toolResult', 'assistant'])

  clock.advanceTo(timeAt('2030-01-01 09:00', 'UTC'))
  await expect.poll(async () => (await replies(kitchen)).length).toBe(2)
  const entries = await log(kitchen)
  expect(entries.map((entry) => entry.kind)).toEqual([
    MESSAGE_KIND,
    REPLY_KIND,
    SCHEDULED_KIND,
    REPLY_KIND,
  ])
  expect(entries[2].data).toMatchObject({
    familiar: ada,
    prompt: 'Remind Aidan to buy milk',
    creator: AIDAN,
  })
  expect(said((await replies(kitchen))[1])).toBe('Time to buy milk, Aidan!')
  await expect
    .poll(() => notifications)
    .toEqual([{ title: 'Ada', body: 'Time to buy milk, Aidan!', url: '/' }])
})

test("a schedule whose room was archived runs in its Familiar's DM with whoever made it", async () => {
  const clock = fakeClock(timeAt('2030-01-01 08:00', 'UTC'))
  const { workspace, create, room } = await open(
    (request) =>
      request.type === 'scheduled'
        ? fauxAssistantMessage('Time to buy milk, Aidan!')
        : request.type === 'tool-result'
          ? fauxAssistantMessage('I will remind you.')
          : fauxAssistantMessage(
              [
                fauxToolCall('schedule', {
                  prompt: 'Remind Aidan to buy milk',
                  at: '2030-01-01 09:00',
                }),
              ],
              { stopReason: 'toolUse' },
            ),
    { now: clock.now, setTimer: clock.setTimer },
  )
  const ada = await create('Ada')
  const id = await workspace.rooms.create({
    name: 'kitchen',
    familiars: [ada],
  })
  const kitchen = await room(id)
  await kitchen.post({
    author: AIDAN,
    text: 'Remind me to buy milk at 9.',
    requestId: 'm1',
  })
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  await workspace.rooms.archive(id)

  clock.advanceTo(timeAt('2030-01-01 09:00', 'UTC'))
  const dm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  await expect.poll(async () => (await replies(dm)).length).toBe(1)
  expect((await log(dm)).map((entry) => entry.kind)).toEqual([
    SCHEDULED_KIND,
    REPLY_KIND,
  ])
  expect(said((await replies(dm))[0])).toBe('Time to buy milk, Aidan!')
  expect(await replies(kitchen)).toHaveLength(1)
})

test("a Familiar's reply to another acts for the person whose message started it", async () => {
  const seen: (string | undefined)[] = []
  const whoami = definePlugin({
    name: 'whoami',
    title: 'Who am I',
    tools: [
      defineTool({
        name: 'whoami',
        description: 'Who this turn is for',
        parameters: schema.obj({}),
        execute: async (_args, _api, context) => {
          seen.push((await services(context).author())?.name)
          return { output: [{ type: 'text', text: 'ok' }] }
        },
      }),
    ],
  })
  const { workspace, create, room } = await open(
    (request) => {
      switch (request.type) {
        case 'message':
          return shown(request).includes('where you were mentioned')
            ? fauxAssistantMessage('İ see. @[Bo Peep] who is this for?')
            : call('stay_quiet', {})
        case 'reply':
          return request.from === 'Ada'
            ? call('whoami', {})
            : call('stay_quiet', {})
        default:
          return fauxAssistantMessage('Done.')
      }
    },
    { plugins: [whoami] },
  )
  const [ada, bo, boPeep] = [
    await create('Ada'),
    await create('Bo'),
    await create('Bo Peep'),
  ]
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo, boPeep],
    }),
  )
  await kitchen.post({
    author: AIDAN,
    text: '@Ada ask Bo.',
    requestId: 'm1',
    mentions: [mention(ada)],
  })
  await expect.poll(() => seen).toEqual(['Aidan'])
  expect((await replies(kitchen))[0]).toMatchObject({
    mentions: [{ id: String(boPeep), start: 7, end: 17 }],
  })
})

test("removing a Familiar stops its turns and schedules, retires its memory, opens the room it led and closes its DM, leaving others' work running", async () => {
  // Messages saying "hold" take until they're released or stopped.
  const held = new Map<string, () => void>()
  const storage = new ReopenableStorage()
  const { workspace, dismiss, create, room } = await open(
    (request, signal) => {
      if (request.type === 'tool-result') {
        return fauxAssistantMessage('I will remind you.')
      }
      if (request.type === 'message' && request.text.startsWith('Remind')) {
        return call('schedule', {
          prompt: 'Remind Aidan to call Mum',
          at: '2099-01-01 09:00',
        })
      }
      if (
        request.type === 'message' &&
        shown(request).includes('where everyone hears it')
      ) {
        return call('stay_quiet', {})
      }
      if (request.type !== 'message' || !request.text.includes('hold')) {
        return echo(request)
      }
      return new Promise((resolve, reject) => {
        held.set(request.text, () => resolve(echo(request) as AssistantMessage))
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    },
    { storage },
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const adaDm = await room(await workspace.rooms.dm(ada, AIDAN.id))
  await adaDm.post({ author: AIDAN, text: 'Remind me at 9.', requestId: 'r' })
  await expect.poll(async () => (await replies(adaDm)).length).toBe(1)
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo],
    }),
  )
  const post = (text: string, mentions?: ReturnType<typeof mention>[]) =>
    kitchen.post({ author: AIDAN, text, requestId: text, mentions })
  await post('@Bo hold on', [mention(bo)])
  await post('@Ada hold the soup', [mention(ada)])
  await post('@Ada queued', [mention(ada)])
  await expect.poll(() => held.size).toBe(2)
  await expect
    .poll(
      async () =>
        (await read(() => workspace.familiars.get(ada)!.watch())).docs[
          'pi.inbox'
        ] as { items: unknown[] },
    )
    .toMatchObject({ items: [expect.anything()] })

  await workspace.familiars.remove(ada)

  // Gone from the workspace, and from the room.
  expect(workspace.familiars.get(ada)).toBeUndefined()
  expect((await workspace.familiars.list()).map(({ id }) => id)).toEqual([bo])
  const listed = (await workspace.rooms.list()).find(
    ({ id }) => id === kitchen.id,
  )
  expect(listed).toMatchObject({
    kind: 'room',
    name: 'kitchen',
    familiars: [bo],
  })
  // Its running and queued turns are stopped; Bo's carries on.
  expect(Object.values(await read(() => kitchen.watchTurns()))).toEqual([
    expect.objectContaining({ familiar: bo }),
  ])
  held.get('@Bo hold on')!()
  await expect
    .poll(async () =>
      (await replies(kitchen)).map((reply) => [reply.familiar, reply.outcome]),
    )
    .toEqual([
      [ada, 'stopped'],
      [bo, 'answered'],
    ])
  // Its DM keeps its history and takes nothing new.
  expect((await replies(adaDm)).map(said)).toEqual(['I will remind you.'])
  await expect(
    adaDm.post({ author: AIDAN, text: 'Hello?', requestId: 'h' }),
  ).rejects.toThrow('This Familiar was removed.')

  // Its schedule and upkeep stopped, and its memory and schedules are retired.
  await dismiss()
  await withHarness(storage, async (harness) => {
    const { items } = await storage.scanTasks({}, 100, undefined, context)
    const ofAda = items.filter(
      (task) =>
        (task.kind === 'familiar.schedule' ||
          task.kind === 'familiar.memory') &&
        (task.input as { familiar: FamiliarId }).familiar === ada,
    )
    expect(ofAda.map((task) => [task.kind, task.state.status]).sort()).toEqual([
      ['familiar.memory', 'terminal'],
      ['familiar.schedule', 'terminal'],
    ])
    expect(await harness.snapshot(Memory, String(ada), context)).toBeUndefined()
    expect(
      await harness.snapshot(Schedules, String(ada), context),
    ).toBeUndefined()
    expect(await harness.snapshot(Memory, String(bo), context)).toBeDefined()
    // Its monitor suggestions too, which Bo's answer started for Bo.
    expect(
      await harness.snapshot(Suggestions, String(ada), context),
    ).toBeUndefined()
    expect(
      await harness.snapshot(Suggestions, String(bo), context),
    ).toBeDefined()
  })
})

test("filing treats another Familiar's reply delivered to a chat as said by that Familiar, not a person", async () => {
  const storage = new ReopenableStorage()
  const { workspace, dismiss, create, room } = await open(echo, { storage })
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [ada, bo],
    }),
  )
  await kitchen.post({ author: AIDAN, text: 'Dinner?', requestId: 'm1' })
  // Bo hears the message, then Ada's reply to it.
  await expect.poll(async () => (await inputs(workspace, bo)).length).toBe(2)
  await dismiss()

  const batch = await withHarness(storage, (harness) =>
    harness.commit(
      async (tx) => nextBatch(tx, bo, null, await tx.doc(People)),
      context,
    ),
  )
  expect(batch.messages.map(({ author, text }) => [author.id, text])).toEqual([
    [AIDAN.id, 'Dinner?'],
  ])
  expect(batch.lines).toContainEqual({
    context: 'Re: Dinner?',
    label: 'said by Ada, another Familiar',
  })
})

/** A 1×1 PNG, as base64. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** Prepares an image by keeping it as it is, as Photon does a small one. */
const keepImages: ImageProcessor = {
  prepare: async (bytes, mimeType) => ({
    data: btoa(String.fromCharCode(...bytes)),
    mimeType,
  }),
}

test('a reply carries the images its tools meant the person to see, and only those', async () => {
  const image = (audience?: string[]) => ({
    type: 'image' as const,
    data: PIXEL,
    mimeType: 'image/png',
    ...(audience && { annotations: { audience } }),
  })
  const pictures = (name: string, ...output: ReturnType<typeof image>[]) =>
    defineTool({
      name,
      description: 'Takes pictures',
      parameters: schema.obj({}),
      execute: async () => ({ output }),
    })
  const { workspace, create, room } = await open(
    (request) =>
      request.type === 'message'
        ? call(request.text, {})
        : fauxAssistantMessage('Done.'),
    {
      images: { processor: keepImages },
      plugins: [
        definePlugin({
          name: 'camera',
          title: 'Camera',
          tools: [
            pictures('for_model', image(), image(['assistant'])),
            pictures('for_both', image(['user', 'assistant']), {
              ...image(['user']),
              data: btoa('not an image'),
            }),
          ],
        }),
      ],
    },
  )
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [await create('Ada')],
    }),
  )
  for (const text of ['for_model', 'for_both']) {
    await kitchen.post({ author: AIDAN, text, requestId: text })
  }
  await expect.poll(() => replies(kitchen)).toHaveLength(2)

  const [hidden, shown] = await replies(kitchen)
  expect(hidden.images).toBeUndefined()
  expect(shown.images).toEqual([
    expect.objectContaining({ mimeType: 'image/png', width: 1, height: 1 }),
  ])
  // The reply copies none of their bytes.
  expect(JSON.stringify([hidden, shown])).not.toContain(PIXEL)
  expect(await workspace.images.get(shown.images![0].id)).toMatchObject({
    mimeType: 'image/png',
  })
})

test("a tool's images are shrunk, and kept only while they fit one record, those for the person still marked", async () => {
  // A pixel with bytes after it, which count towards its size.
  const sized = (length: number) =>
    btoa(atob(PIXEL) + '\0'.repeat((length / 4) * 3 - atob(PIXEL).length))
  const [photo, big] = [sized(4_000_000), sized(2_800_000)]
  const image = (data: string) => ({
    type: 'image' as const,
    data,
    mimeType: 'image/png',
  })
  const results: ToolResultMessage[] = []
  const { workspace, create, room } = await open(
    (request) => {
      if (request.type === 'message') {
        return call('album', {})
      }
      results.push(
        ...request.context.messages.filter(
          (message) => message.role === 'toolResult',
        ),
      )
      return fauxAssistantMessage('Done.')
    },
    {
      images: {
        processor: {
          prepare: async (bytes, mimeType) => ({
            data: bytes.length > 2_500_000 ? PIXEL : big,
            mimeType,
          }),
        },
      },
      plugins: [
        definePlugin({
          name: 'camera',
          title: 'Camera',
          tools: [
            defineTool({
              name: 'album',
              description: 'Shows an album',
              parameters: schema.obj({}),
              execute: async () => ({
                output: [
                  {
                    ...image(photo),
                    annotations: { audience: ['user'] },
                  },
                  image(btoa('not an image')),
                  image(big),
                  image(big),
                  image(big),
                ],
              }),
            }),
          ],
        }),
      ],
    },
  )
  const kitchen = await room(
    await workspace.rooms.create({
      name: 'kitchen',
      familiars: [await create('Ada')],
    }),
  )
  await kitchen.post({ author: AIDAN, text: 'Album?', requestId: 'm' })
  await expect.poll(() => replies(kitchen)).toHaveLength(1)

  const [{ content }] = results
  expect(
    content.flatMap((part) => (part.type === 'image' ? part.data.length : [])),
  ).toEqual([PIXEL.length, big.length, big.length])
  const note = content.findLast((part) => part.type === 'text')?.text
  expect(note).toContain('cannot be prepared')
  expect(note).toContain('An image was left out')
  expect((await replies(kitchen))[0].images).toHaveLength(1)
})

test('an uploaded image reaches the Familiars its message is delivered to; catch-up and memory see only how many', async () => {
  const seen: ScriptedRequest[] = []
  const storage = new ReopenableStorage()
  const { workspace, dismiss, create, room } = await open(
    (request) => {
      seen.push(request)
      return echo(request)
    },
    { storage, images: { processor: keepImages } },
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const id = await workspace.rooms.create({ name: 'kitchen', familiars: [ada] })
  const kitchen = await room(id)
  const ref = await workspace.images.upload(
    Uint8Array.from(atob(PIXEL), (char) => char.charCodeAt(0)),
  )
  expect(ref).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{32}$/),
    mimeType: 'image/png',
    width: 1,
    height: 1,
  })
  const message = {
    author: AIDAN,
    text: 'Look',
    requestId: 'm1',
    images: [ref.id],
  }
  const entry = await kitchen.post(message)
  // A retry posts nothing more.
  expect(await kitchen.post(message)).toBe(entry)
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  const messages = (await log(kitchen)).filter(
    (each) => each.kind === MESSAGE_KIND,
  )
  expect(messages.map((each) => each.data)).toEqual([
    expect.objectContaining({ images: [ref] }),
  ])

  // Ada's chat keeps a reference to the image; her request has its bytes,
  // after the message's words.
  const chat = (await read(() => workspace.familiars.get(ada)!.watch())).entries
  const stored = chat.find((each) => each.kind === MESSAGE_KIND)!
  expect(stored.model![0].content.at(-1)).toEqual({
    type: 'image',
    mimeType: 'image/png',
    data: `familiar-image:${ref.id}`,
  })
  const input = seen
    .find((request) => request.type === 'message')!
    .context.messages.findLast((message) => message.role === 'user')!
  expect(Array.isArray(input.content) && input.content.slice(-2)).toEqual([
    { type: 'text', text: expect.stringMatching(/\nLook$/) },
    { type: 'image', data: PIXEL, mimeType: 'image/png' },
  ])

  // Bo joins later and is shown the message as a line, without the image.
  await workspace.rooms.update(id, { familiars: [ada, bo] })
  await kitchen.post({
    author: AIDAN,
    text: '@Bo hi',
    requestId: 'm2',
    mentions: [mention(bo)],
  })
  await expect
    .poll(async () => (await inputs(workspace, bo))[0]?.context)
    .toContain('[Aidan]: Look [1 image]')
  await dismiss()

  // Memory files the words and how many images came with them.
  const batch = await withHarness(storage, (harness) =>
    harness.commit(
      async (tx) => nextBatch(tx, ada, null, await tx.doc(People)),
      context,
    ),
  )
  expect(batch.messages[0].text).toBe('Look [1 image]')
})

test('Familiars see the name and ID of each file sent; memory keeps only its name', async () => {
  const seen: ScriptedRequest[] = []
  const storage = new ReopenableStorage()
  const kept: FileRef[] = []
  const { workspace, dismiss, create, room } = await open(
    (request) => {
      seen.push(request)
      return echo(request)
    },
    {
      storage,
      files: {
        save: async (name, bytes) => {
          let size = 0
          for await (const part of bytes) {
            size += part.length
          }
          const ref = { id: `file-${kept.length}`, name, size }
          kept.push(ref)
          return ref
        },
        open: async (id) => {
          const ref = kept.find((each) => each.id === id)
          return ref && { ...ref, bytes: (async function* () {})() }
        },
      },
    },
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const id = await workspace.rooms.create({ name: 'kitchen', familiars: [ada] })
  const kitchen = await room(id)
  const ref = await workspace.files.upload(
    'bracket.stl',
    new Blob(['solid']).stream() as unknown as AsyncIterable<Uint8Array>,
  )
  await kitchen.post({
    author: AIDAN,
    text: 'Slice it',
    requestId: 'm1',
    files: [ref.id],
  })
  await expect.poll(async () => (await replies(kitchen)).length).toBe(1)
  expect((await log(kitchen))[0].data).toMatchObject({ files: [ref] })
  const shown = 'Slice it\n[File "bracket.stl", 1 KB, id file-0]'
  expect(seen.find((request) => request.type === 'message')).toMatchObject({
    text: shown,
  })
  await expect(
    kitchen.post({
      author: AIDAN,
      text: '',
      requestId: 'm2',
      files: ['gone'],
    }),
  ).rejects.toMatchObject({ code: 'missing' })

  // Bo joins later, and can still collect it.
  await workspace.rooms.update(id, { familiars: [ada, bo] })
  await kitchen.post({
    author: AIDAN,
    text: '@Bo hi',
    requestId: 'm3',
    mentions: [mention(bo)],
  })
  await expect
    .poll(async () => (await inputs(workspace, bo))[0]?.context)
    .toContain('[Aidan]: Slice it\n  [File "bracket.stl", 1 KB, id file-0]')
  await dismiss()

  const batch = await withHarness(storage, (harness) =>
    harness.commit(
      async (tx) => nextBatch(tx, ada, null, await tx.doc(People)),
      context,
    ),
  )
  expect(batch.messages[0].text).toBe('Slice it [file "bracket.stl"]')
})

test('a reply carries the files its tools attached, unless the call failed, and other Familiars can collect them', async () => {
  const seen: ScriptedRequest[] = []
  const names: string[] = []
  const attach = (name: string, isError: boolean) =>
    defineTool({
      name,
      description: 'Attaches a file',
      parameters: schema.obj({}),
      execute: async (_args, _api, context) => {
        await services(context).attachFile(
          `${name}.stl`,
          (async function* () {
            yield new TextEncoder().encode('solid')
          })(),
        )
        return { isError, details: { kept: true } }
      },
    })
  const { workspace, create, room } = await open(
    (request) => {
      seen.push(request)
      return request.type === 'message' && request.text.startsWith('make')
        ? call(request.text, {})
        : request.type === 'tool-result'
          ? fauxAssistantMessage('')
          : call('stay_quiet', {})
    },
    {
      files: {
        save: async (name, bytes) => {
          let size = 0
          for await (const part of bytes) {
            size += part.length
          }
          names.push(name)
          return { id: `file-${names.length}`, name, size }
        },
        open: async () => undefined,
      },
      plugins: [
        definePlugin({
          name: 'maker',
          title: 'Maker',
          tools: [attach('make_part', false), attach('make_mess', true)],
        }),
      ],
    },
  )
  const [ada, bo] = [await create('Ada'), await create('Bo')]
  const id = await workspace.rooms.create({ name: 'shed', familiars: [ada] })
  const shed = await room(id)
  await shed.post({ author: AIDAN, text: 'make_mess', requestId: 'm1' })
  await expect.poll(() => replies(shed)).toHaveLength(1)
  await workspace.rooms.update(id, { familiars: [ada, bo] })
  await shed.post({
    author: AIDAN,
    text: 'make_part',
    requestId: 'm2',
    mentions: [],
  })
  await expect
    .poll(async () => (await replies(shed)).filter(({ files }) => files))
    .not.toHaveLength(0)

  const all = await replies(shed)
  expect(all[0].files).toBeUndefined()
  const sent = all.find(({ files }) => files)!
  expect(sent.files).toMatchObject([{ name: 'make_part.stl', size: 5 }])
  const line = `[File "make_part.stl", 1 KB, id ${sent.files![0].id}]`
  await expect
    .poll(() =>
      seen.some(
        (request) => request.type === 'reply' && request.text.includes(line),
      ),
    )
    .toBe(true)
})
