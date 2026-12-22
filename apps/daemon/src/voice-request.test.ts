import type { Decide } from '@familiar-ai/core'
import { expect, test, vi } from 'vitest'
import { decidedUnderstanding } from './voice-request.ts'

const familiars = [
  { id: 1, name: 'GLaDOS' },
  { id: 2, name: 'Printy' },
]

/** A decision model that answers each question with `choices`, or none. */
const deciding = (choices?: Record<string, string>) =>
  vi.fn<Decide>(
    async () =>
      choices &&
      Object.fromEntries(
        Object.entries(choices).map(([name, choice]) => [
          name,
          { type: 'choice', choice, probabilities: {}, confidence: 1 },
        ]),
      ),
  )

test('one call chooses between the Familiars, the usual one meaning no one named, and what is asked', async () => {
  const decide = deciding({ addressee: '2', kind: 'act' })
  expect(
    await decidedUnderstanding(decide)(
      'Ask Printy to pause',
      familiars,
      1,
      false,
    ),
  ).toEqual({ familiar: 2, kind: 'act', chat: false })
  expect(decide).toHaveBeenCalledOnce()
  const [context, , forFamiliar] = decide.mock.calls[0]!
  // Charged to whoever answers: the one named, else the usual one.
  if (typeof forFamiliar !== 'function') {
    throw new Error('Charged before the answers were known.')
  }
  expect(forFamiliar(await decide.mock.results[0]!.value)).toBe(2)
  expect(forFamiliar(undefined)).toBe(1)
  expect(Object.keys(context.questions.addressee!.criteria)).toEqual(['1', '2'])
  expect(Object.keys(context.questions.kind!.criteria)).toEqual([
    'act',
    'ask',
    'chat',
  ])
})

test('alone, only what is asked; anything unexpected means the usual Familiar, asked to find out', async () => {
  const alone = deciding({ kind: 'chat' })
  expect(
    await decidedUnderstanding(alone)('Hi', familiars.slice(0, 1), 1, false),
  ).toEqual({ familiar: 1, kind: 'chat', chat: false })
  expect(Object.keys(alone.mock.calls[0]![0].questions)).toEqual([
    'kind',
    'exchange',
  ])

  for (const decide of [
    deciding(),
    deciding({ addressee: '9', kind: 'dance' }),
  ]) {
    expect(
      await decidedUnderstanding(decide)('Ask Printy', familiars, 1, false),
    ).toEqual({ familiar: 1, kind: 'ask', chat: false })
  }
})

test('an answer that names another Familiar is still for the one that asked', async () => {
  const decide = deciding({ addressee: '1' })
  const understand = decidedUnderstanding(decide)
  const asked = 'Shall I pass it on to Printy?'
  await understand('Yes, send it to Printy', familiars, 1, false, asked)
  await understand('Yes, send it to Printy', familiars, 1, false)
  const [answer, fresh] = decide.mock.calls.map(([context]) => context)
  expect(answer!.state).toEqual({
    answering: asked,
    spoken: 'Yes, send it to Printy',
  })
  expect(fresh!.state).toEqual({ spoken: 'Yes, send it to Printy' })
  // Being named means something else in an answer.
  expect(answer!.questions.addressee).not.toEqual(fresh!.questions.addressee)
})

test('words open a chat or end one; without an answer it stays as it was', async () => {
  const chat = async (chatting: boolean, exchange?: string) => {
    const decide = deciding(exchange ? { exchange } : undefined)
    const understood = await decidedUnderstanding(decide)(
      'Hi',
      familiars,
      2,
      chatting,
    )
    return {
      chat: understood.chat,
      asked: decide.mock.calls[0]![0].questions.exchange!.instructions,
    }
  }
  const opened = await chat(false, 'chat')
  const ended = await chat(true, 'once')
  expect(opened.chat).toBe(true)
  expect(ended.chat).toBe(false)
  // Opening and ending are different questions.
  expect(opened.asked).not.toEqual(ended.asked)
  expect((await chat(false, 'once')).chat).toBe(false)
  expect((await chat(true, 'chat')).chat).toBe(true)
  for (const chatting of [true, false]) {
    expect((await chat(chatting)).chat).toBe(chatting)
    expect((await chat(chatting, 'dance')).chat).toBe(chatting)
  }
})
