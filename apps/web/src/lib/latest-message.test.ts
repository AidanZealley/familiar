import type {
  Question,
  RoomJobs,
  Transcript,
  TranscriptItem,
} from '@familiar-ai/client'
import { expect, test, vi } from 'vitest'
import { SHOW_CARD } from '../cards/catalog'
import { latestMessage, waitingQuestion } from './latest-message'

// Opens the workspace's stream as it loads.
vi.mock('./familiar', () => ({}))

const reply = (id: string, text: string, more: object = {}) =>
  ({
    type: 'reply',
    id,
    familiar: 1,
    text,
    thinking: '',
    toolCalls: [],
    stopped: false,
    ...more,
  }) as TranscriptItem
const said = (items: TranscriptItem[], replying: Transcript['replying'] = []) =>
  latestMessage({ items, replying }, 1)

test('shows the newest words its Familiar said, passing over anything without any', () => {
  expect(said([])).toBeUndefined()
  expect(
    said([
      reply('a', 'Rain **later**.\n\n- Take a [coat](https://example.com)'),
      reply('b', ''),
      reply('c', 'Nothing to add', { quiet: true }),
      reply('d', 'Someone else', { familiar: 2 }),
    ]),
  ).toEqual({
    id: 'a',
    text: 'Rain **later**.\n\n- Take a [coat](https://example.com)',
  })
})

test('keeps the last message while it thinks, then shows the reply as it is written', () => {
  const items = [reply('a', 'Before')]
  expect(said(items, [{ familiar: 1 }])?.text).toBe('Before')
  expect(said(items, [{ familiar: 1, text: 'Now' }])).toEqual({
    id: 'live',
    after: 'a',
    text: 'Now',
    live: true,
  })
  expect(said(items, [{ familiar: 2, text: 'Other' }])?.text).toBe('Before')
})

test('a background job’s question waits its turn with the chat’s, and says whose it is', () => {
  const ask = (id: string, at: number) => ({ id, at }) as Question
  const jobs = (at: number) =>
    ({
      1: { familiar: 1, title: 'Tidy up', questions: [ask('job', at)] },
      2: { familiar: 2, title: 'Other', questions: [ask('other', 0)] },
    }) as unknown as RoomJobs
  const chat = { replying: [{ familiar: 1, questions: [ask('chat', 5)] }] }
  const waiting = { question: ask('job', 3), job: 'Tidy up' }
  expect(waitingQuestion(1, { replying: [] }, jobs(3))).toEqual(waiting)
  expect(waitingQuestion(1, chat, jobs(3))).toEqual(waiting)
  expect(waitingQuestion(1, chat, jobs(9))).toEqual({
    question: ask('chat', 5),
  })
  expect(waitingQuestion(3, chat, jobs(3))).toBeUndefined()
})

test('says so when a reply failed, rather than showing an old one as new', () => {
  expect(
    said([reply('a', 'Before'), reply('b', '', { error: 'No model' })])?.text,
  ).toBe("I couldn't answer that.")
})

test('shows the card or pictures of the whole reply, and none from the one before', () => {
  const image = { id: 'p1' }
  const card = {
    id: 'call',
    name: SHOW_CARD,
    status: 'done',
    details: { spec: { root: 'a', elements: {} } },
  }
  const showed = [
    reply('entry:1:0', '', { toolCalls: [card] }),
    reply('entry:1:1', 'Here it is'),
  ]
  expect(said(showed)).toMatchObject({
    id: 'entry:1',
    text: 'Here it is',
    media: { kind: 'card', call: 'call' },
  })
  expect(said([reply('entry:2:0', '', { images: [image] })])).toMatchObject({
    text: '',
    media: { kind: 'pictures', images: [image] },
  })
  expect(said([...showed, reply('entry:3:0', 'Bye')])?.media).toBeUndefined()
})

test('a reply follows the same message while it is written and once it is posted', () => {
  const before = reply('entry:1:0', 'Before')
  const live = said([before], [{ familiar: 1, text: 'No' }])
  const done = said([before, reply('entry:2:0', ''), reply('entry:2:1', 'Now')])
  expect(live?.after).toBe('entry:1')
  expect(done).toMatchObject({ id: 'entry:2', after: 'entry:1' })
})

test('a question waits beside the last message, oldest first and only its own', () => {
  const [first, second] = ['q1', 'q2'].map((id, at) => ({ id, at }) as Question)
  const replying = [
    { familiar: 2, questions: [second!] },
    { familiar: 1, questions: [first!, second!] },
  ]
  expect(waitingQuestion(1, { replying })?.question).toBe(first)
  expect(waitingQuestion(1, { replying: [{ familiar: 1 }] })).toBeUndefined()
  expect(said([reply('a', 'Before')], replying)?.text).toBe('Before')
})
