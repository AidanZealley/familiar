import type { TranscriptView, EntryRecord } from '@earendil-works/pi-durable'
import type { RoomActivity } from '@familiar-ai/core/http'
import { expect, test } from 'vitest'
import { composeMessage } from './mentions.ts'
import {
  HANDOFF_KIND,
  JOB_KIND,
  MESSAGE_KIND,
  NOTE_KIND,
  NOTICE_KIND,
  REPLY_KIND,
  TOOL_RUN_KIND,
  toRoomTranscript,
} from './transcript.ts'

// Entries as a room log commits them: IDs ascend in commit order.
const entry = (id: number, kind: string, data: object) =>
  ({ id, conversationId: 1, kind, data }) as unknown as EntryRecord

const aidan = { id: 'aidan', name: 'Aidan' }

const said = (id: number, text: string, author = aidan) =>
  entry(id, MESSAGE_KIND, { author, text, at: id * 1000 })

const text = (text: string) => ({ type: 'text', text })

const assistant = (content: object[], stopReason = 'stop', timestamp = 1) => ({
  role: 'assistant',
  content,
  stopReason,
  timestamp,
})

const toolResult = (toolCallId: string, output: string) => ({
  role: 'toolResult',
  toolCallId,
  content: [text(output)],
  isError: false,
})

const clock = { type: 'toolCall', id: 'c1', name: 'clock', arguments: {} }

const replied = (
  id: number,
  cause: number,
  messages: object[],
  outcome = 'answered',
) =>
  entry(id, REPLY_KIND, {
    familiar: 3,
    name: 'Ada',
    cause,
    outcome,
    messages,
    at: id * 1000,
  })

const viewOf = (...entries: EntryRecord[]) =>
  ({
    conversation: {},
    items: entries.map((entry) => ({ kind: 'entry', entry })),
    docs: {},
  }) as unknown as TranscriptView

test('maps stored room mention spans to the assistant message that contains them', () => {
  const token = '@[Bo Peep]'
  const mention = { kind: 'familiar', id: '8' }
  const prefix = 'Checking.\nHere it is\n'
  const reply = entry(1, REPLY_KIND, {
    familiar: 3,
    outcome: 'answered',
    messages: [
      assistant([text('Checking.'), clock]),
      toolResult('c1', 'Found it'),
      assistant([]),
      assistant([text('Here it is'), text(token)]),
    ],
    mentions: [
      { ...mention, start: prefix.length, end: prefix.length + token.length },
    ],
  })

  const { items } = toRoomTranscript(viewOf(reply))
  expect(items[0]).not.toHaveProperty('mentions')
  expect(items.at(-1)).toMatchObject({
    text: 'Here it is\n' + token,
    mentions: [
      {
        ...mention,
        start: 'Here it is\n'.length,
        end: 'Here it is\n'.length + token.length,
      },
    ],
  })
})

test("a reply's images and files are on its last item", () => {
  const image = { id: 'a', mimeType: 'image/png', width: 1, height: 1 }
  const file = { id: 'f', name: 'clock.stl', size: 1 }
  const reply = replied(3, 2, [
    assistant([clock]),
    toolResult('c1', '12:00'),
    assistant([text('Noon.')]),
  ])
  const { items } = toRoomTranscript(
    viewOf({
      ...reply,
      data: { ...(reply.data as object), images: [image], files: [file] },
    } as unknown as EntryRecord),
  )
  expect(items[0]).not.toHaveProperty('images')
  expect(items[0]).not.toHaveProperty('files')
  expect(items[1]).toMatchObject({
    text: 'Noon.',
    images: [image],
    files: [file],
  })
})

test("people's messages and copied replies render in order, with each reply's tool calls settled", () => {
  const view = viewOf(
    said(1, 'Hello'),
    said(2, 'What time is it?'),
    replied(3, 2, [
      assistant([text('Checking.'), clock]),
      toolResult('c1', '12:00'),
      assistant([text('Noon.')]),
    ]),
  )
  const { items, busy } = toRoomTranscript(view)
  expect(busy).toBe(false)
  expect(items).toEqual([
    expect.objectContaining({ type: 'message', text: 'Hello', at: 1000 }),
    expect.objectContaining({ type: 'message', text: 'What time is it?' }),
    expect.objectContaining({
      type: 'reply',
      id: 'entry:3:0',
      familiar: 3,
      name: 'Ada',
      text: 'Checking.',
      toolCalls: [expect.objectContaining({ status: 'done', output: '12:00' })],
    }),
    expect.objectContaining({ type: 'reply', id: 'entry:3:2', text: 'Noon.' }),
  ])

  // A stopped reply says so; a failed one with nothing said still shows it
  // failed, and one that stopped at a limit says why on its last item.
  const stopped = toRoomTranscript(
    viewOf(
      replied(4, 2, [assistant([text('Half')], 'aborted')], 'stopped'),
      replied(5, 2, [], 'failed'),
      entry(6, REPLY_KIND, {
        familiar: 3,
        name: 'Ada',
        cause: 1,
        outcome: 'failed',
        failure: { reason: 'turn_limit', detail: '40 turns' },
        messages: [assistant([text('Still working')])],
      }),
      replied(7, 3, [], 'stopped'),
    ),
  ).items
  expect(stopped).toMatchObject([
    { type: 'reply', text: 'Half', stopped: true },
    { type: 'reply', error: 'The reply failed.', retry: 5 },
    {
      type: 'reply',
      text: 'Still working',
      error: 'Stopped at its limit of 40 turns.',
    },
    { type: 'reply', id: 'entry:7', text: '', stopped: true, at: 7000 },
  ])
})

test("a failed reply can be tried again until its Familiar's next reply to the same entry, or while that's under way", () => {
  const failed = replied(3, 2, [assistant([text('Hm')], 'error')], 'failed')
  const retryOf = (...entries: EntryRecord[]) =>
    toRoomTranscript(viewOf(said(2, 'Hi'), ...entries)).items.map(
      (item) => (item.type === 'reply' && item.retry) || false,
    )

  expect(retryOf(failed)).toEqual([false, 3])
  // Another Familiar's reply to it, or Ada's to something else, changes nothing.
  expect(
    retryOf(
      failed,
      entry(4, REPLY_KIND, {
        familiar: 4,
        cause: 2,
        outcome: 'answered',
        messages: [],
      }),
      replied(5, 1, [], 'answered'),
    ),
  ).toEqual([false, 3])
  expect(retryOf(failed, replied(4, 2, [assistant([text('Hi!')])]))).toEqual([
    false,
    false,
    false,
  ])
  const retrying = toRoomTranscript(viewOf(said(2, 'Hi'), failed), {
    3: { familiar: 3, cause: 2, status: 'queued' },
  } as unknown as RoomActivity).items
  expect(retrying[1]).not.toHaveProperty('retry')
})

test('a schedule coming due shows only once a reply follows it', () => {
  const due = (id: number) =>
    entry(id, 'familiar.scheduled', { familiar: 3, prompt: 'Check', due: id })
  const { items } = toRoomTranscript(
    viewOf(due(1), due(2), replied(3, 2, [assistant([text('Finished.')])])),
  )
  expect(items.map(({ id }) => id)).toEqual(['entry:2', 'entry:3:0'])
})

test('a handoff shows who asked whom, and a quiet reply says it passed', () => {
  const quiet = {
    type: 'toolCall',
    id: 'q1',
    name: 'stay_quiet',
    arguments: {},
  }
  const { items } = toRoomTranscript(
    viewOf(
      said(1, 'Paint?'),
      entry(2, HANDOFF_KIND, {
        from: 3,
        to: 4,
        note: 'Which paint?',
        hops: 1,
        cause: 1,
        at: 2000,
      }),
      replied(
        3,
        2,
        [assistant([quiet], 'toolUse'), toolResult('q1', 'You stayed quiet.')],
        'quiet',
      ),
    ),
  )
  expect(items.slice(1)).toEqual([
    {
      type: 'handoff',
      id: 'entry:2',
      from: 3,
      to: 4,
      note: 'Which paint?',
      at: 2000,
    },
    expect.objectContaining({
      type: 'reply',
      text: '',
      quiet: true,
      toolCalls: [
        expect.objectContaining({ name: 'stay_quiet', status: 'done' }),
      ],
    }),
  ])
})

test("a host's note is an item of its own, with no author", () => {
  const { items } = toRoomTranscript(
    viewOf(entry(1, NOTE_KIND, { text: 'Sam joined.', at: 1000 })),
  )
  expect(items).toEqual([
    { type: 'note', id: 'entry:1', text: 'Sam joined.', at: 1000 },
  ])
})

test('a background job that ended says how, and why one that failed broke off', () => {
  const ended = {
    job: 40,
    familiar: 3,
    title: 'Model the bracket',
    author: aidan,
    text: 'Saved as bracket.stl.',
    at: 1000,
  }
  const { items } = toRoomTranscript(
    viewOf(
      entry(1, JOB_KIND, { ...ended, outcome: 'finished' }),
      entry(2, JOB_KIND, {
        ...ended,
        outcome: 'failed',
        failure: { reason: 'model_error', detail: 'Overloaded' },
      }),
    ),
  )
  expect(items).toEqual([
    { type: 'job', id: 'entry:1', ...ended, outcome: 'finished' },
    {
      type: 'job',
      id: 'entry:2',
      ...ended,
      outcome: 'failed',
      error: 'The model failed: Overloaded',
    },
  ])
})

test('running Familiars appear together without adding items to the transcript', () => {
  const view = viewOf(said(1, 'Hello'), said(2, 'Anyone there?'))
  const turns = {
    3: { familiar: 3, cause: 1, status: 'queued' },
    4: { familiar: 4, cause: 1, status: 'elsewhere' },
    5: {
      familiar: 5,
      cause: 2,
      status: 'running',
      generation: { attempt: 0, message: assistant([text('Partial')]) },
    },
    6: { familiar: 6, cause: 2, status: 'running' },
    7: { familiar: 7, cause: 100, status: 'queued' },
  } as unknown as RoomActivity
  const { items, replying, busy } = toRoomTranscript(view, turns)
  expect(items).toMatchObject([
    { type: 'message', id: 'entry:1' },
    { type: 'message', id: 'entry:2' },
  ])
  expect(replying).toEqual([{ familiar: 5, text: 'Partial' }, { familiar: 6 }])
  expect(busy).toBe(true)

  const pickedUp = toRoomTranscript(view, {
    ...turns,
    3: { ...turns[3]!, status: 'running', round: 0 },
  })
  expect(pickedUp.items).toEqual(items)
  expect(pickedUp.replying).toContainEqual({ familiar: 3 })

  expect(toRoomTranscript(view, { 7: turns[7]! }).busy).toBe(true)
})

test('live tool output, questions and model retries stay with the replying Familiar', () => {
  const question = {
    id: 'q1',
    familiar: 3,
    callId: 'c3',
    tool: 'unlock',
    at: 1,
    kind: 'tool',
    arguments: {},
  }
  const retrying = { at: 5000, error: 'Rate limited' }
  const { items, replying } = toRoomTranscript(viewOf(said(1, 'Hello')), {
    3: {
      familiar: 3,
      cause: 1,
      status: 'running',
      questions: [question],
      generation: {
        attempt: 0,
        message: assistant([
          text("I'll check the time."),
          { ...clock, arguments: { zone: 'UTC' } },
        ]),
      },
      tools: [{ callId: 'c1', name: 'clock', status: 'done', output: '12:00' }],
    },
    4: {
      familiar: 4,
      cause: 1,
      status: 'running',
      generation: { attempt: 1, retry: retrying },
    },
  } as unknown as RoomActivity)
  expect(items).toHaveLength(1)
  expect(replying).toEqual([
    {
      familiar: 3,
      text: "I'll check the time.",
      questions: [question],
      tools: [
        {
          id: 'c1',
          name: 'clock',
          arguments: { zone: 'UTC' },
          status: 'done',
          output: '12:00',
        },
      ],
    },
    { familiar: 4, retrying },
  ])
})

test('a message keeps the mentions its author picked', () => {
  const { text, mentions } = composeMessage([
    'Thanks ',
    { kind: 'familiar', id: 3, name: 'Ada' },
    ' and ',
    { kind: 'person', id: 'bo', name: 'Bo' },
    '!',
  ])
  expect(text).toBe('Thanks @Ada and @Bo!')
  expect(mentions).toEqual([
    { kind: 'familiar', id: '3', start: 7, end: 11 },
    { kind: 'person', id: 'bo', start: 16, end: 19 },
  ])
  expect(mentions.map(({ start, end }) => text.slice(start, end))).toEqual([
    '@Ada',
    '@Bo',
  ])

  const view = viewOf(
    entry(1, MESSAGE_KIND, { author: aidan, text, at: 1, mentions }),
  )
  expect(toRoomTranscript(view).items[0]).toMatchObject({ mentions })
})

test("a script's tool calls show while it runs and from its result once done", () => {
  const script = { type: 'toolCall', id: 's1', name: 'codemode', arguments: {} }
  const { replying } = toRoomTranscript(viewOf(said(1, 'Hello')), {
    3: {
      familiar: 3,
      cause: 1,
      status: 'running',
      tools: [{ callId: 's1', name: 'codemode', status: 'running' }],
      nestedTools: [
        {
          callId: 's1/c1',
          parentCallId: 's1',
          name: 'mcp__linear__list_issues',
          status: 'done',
          summary: { isError: true, error: 'Unauthorized' },
        },
        {
          callId: 's1/c2',
          parentCallId: 's1',
          name: 'mcp__linear__get_issue',
          status: 'running',
        },
      ],
    },
  } as unknown as RoomActivity)
  expect(replying[0]!.tools![0]!.calls).toEqual([
    {
      id: 's1/c1',
      name: 'mcp__linear__list_issues',
      status: 'error',
      error: 'Unauthorized',
    },
    { id: 's1/c2', name: 'mcp__linear__get_issue', status: 'running' },
  ])

  const { items } = toRoomTranscript(
    viewOf(
      said(1, 'Hello'),
      replied(2, 1, [
        assistant([script], 'toolUse'),
        {
          ...toolResult('s1', 'Done'),
          details: {
            calls: [
              {
                id: 1,
                name: 'mcp__linear__list_issues',
                args: '{}',
                status: 'ok',
              },
            ],
          },
        },
      ]),
    ),
  )
  const reply = items.find((item) => item.type === 'reply')
  expect(reply?.type === 'reply' && reply.toolCalls[0]!.calls).toEqual([
    { id: '1', name: 'mcp__linear__list_issues', status: 'done' },
  ])
})

test('a message a Familiar passed on says which, with what it added', () => {
  const forwardedBy = { familiar: 3, name: 'Ada', context: 'For tonight.' }
  const { items } = toRoomTranscript(
    viewOf(
      entry(1, MESSAGE_KIND, { author: aidan, text: 'Hi', forwardedBy, at: 1 }),
      said(2, 'Hello'),
    ),
  )
  expect(items[0]).toMatchObject({ type: 'message', text: 'Hi', forwardedBy })
  expect(items[1]).not.toHaveProperty('forwardedBy')
})

test('a notice shows its repeat count and keeps a successful action over later failures', () => {
  const ran = (id: number, action: number, outcome: string) =>
    entry(id, TOOL_RUN_KIND, { outcome, from: { notice: 1, action } })

  const [notice] = toRoomTranscript(
    viewOf(
      entry(1, NOTICE_KIND, {
        familiar: 3,
        occurrence: 'door',
        actions: [],
        at: 1000,
      }),
      ran(2, 0, 'failed'),
      ran(3, 0, 'done'),
      ran(4, 0, 'failed'),
      ran(5, 1, 'failed'),
      entry(6, 'familiar.repeats', { occurrence: 'door', count: 5 }),
      entry(7, 'familiar.repeats', { occurrence: 'other', count: 2 }),
    ),
  ).items

  expect(notice).toMatchObject({
    type: 'notice',
    entry: 1,
    count: 5,
    runs: { 0: { outcome: 'done' }, 1: { outcome: 'failed' } },
  })
})

test('a run from a card adds nothing to the chat, as its card shows it', () => {
  const { items } = toRoomTranscript(
    viewOf(
      entry(1, TOOL_RUN_KIND, { outcome: 'done', from: { card: 'call-1' } }),
      entry(2, TOOL_RUN_KIND, { outcome: 'done' }),
    ),
  )
  expect(items.map(({ id }) => id)).toEqual(['entry:2'])
})
