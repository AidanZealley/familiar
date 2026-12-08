import { expect, test, vi } from 'vitest'
import { classifierUnderstanding } from './voice-request.ts'

const familiars = [
  { id: 1, name: 'GLaDOS' },
  { id: 2, name: 'Printy' },
]

function models(
  answers: Record<string, string> | Error,
  offered = [{ id: 'typesafe/jev-1.14' }],
) {
  return {
    getAvailableOfType: vi.fn(async () => offered),
    classify: vi.fn(async () => {
      if (answers instanceof Error) {
        throw answers
      }
      return {
        answers: Object.fromEntries(
          Object.entries(answers).map(([name, choice]) => [
            name,
            { type: 'choice', choice },
          ]),
        ),
      }
    }),
  } as unknown as Parameters<typeof classifierUnderstanding>[0]
}

test('one call chooses between the Familiars, the usual one meaning no one named, and what is asked', async () => {
  const jev = models({ addressee: '2', kind: 'act' }, [
    { id: 'other' },
    { id: 'typesafe/jev-1.14' },
  ])
  expect(
    await classifierUnderstanding(jev)('Ask Printy to pause', familiars, 1),
  ).toEqual({ familiar: 2, kind: 'act' })
  expect(jev.classify).toHaveBeenCalledOnce()
  const [model, context] = vi.mocked(jev.classify).mock.calls[0]!
  expect(model.id).toBe('typesafe/jev-1.14')
  expect(Object.keys(context.questions.addressee!.criteria)).toEqual(['1', '2'])
  expect(Object.keys(context.questions.kind!.criteria)).toEqual([
    'act',
    'ask',
    'chat',
  ])
})

test('alone, only what is asked; anything unexpected means the usual Familiar, asked to find out', async () => {
  const alone = models({ kind: 'chat' })
  expect(
    await classifierUnderstanding(alone)('Hi', familiars.slice(0, 1), 1),
  ).toEqual({ familiar: 1, kind: 'chat' })
  expect(
    Object.keys(vi.mocked(alone.classify).mock.calls[0]![1].questions),
  ).toEqual(['kind'])

  for (const jev of [
    models(new Error('down')),
    models({ addressee: '9', kind: 'dance' }),
    models({ addressee: '2', kind: 'act' }, []),
  ]) {
    expect(
      await classifierUnderstanding(jev)('Ask Printy', familiars, 1),
    ).toEqual({ familiar: 1, kind: 'ask' })
  }
})
