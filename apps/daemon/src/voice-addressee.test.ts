import { expect, test, vi } from 'vitest'
import { classifierAddressee } from './voice-addressee.ts'

const familiars = [
  { id: 1, name: 'GLaDOS' },
  { id: 2, name: 'Printy' },
]

function models(
  choice: string | Error,
  offered = [{ id: 'typesafe/jev-1.14' }],
) {
  return {
    getAvailableOfType: vi.fn(async () => offered),
    classify: vi.fn(async () => {
      if (choice instanceof Error) {
        throw choice
      }
      return { answers: { addressee: { type: 'choice', choice } } }
    }),
  } as unknown as Parameters<typeof classifierAddressee>[0]
}

test('the classifier chooses between the Familiars, the usual one meaning no one named', async () => {
  const jev = models('2', [{ id: 'other' }, { id: 'typesafe/jev-1.14' }])
  expect(await classifierAddressee(jev)('Ask Printy', familiars, 1)).toBe(2)
  const [model, context] = vi.mocked(jev.classify).mock.calls[0]!
  expect(model.id).toBe('typesafe/jev-1.14')
  expect(Object.keys(context.questions.addressee!.criteria)).toEqual(['1', '2'])
})

test('anything unexpected leaves it with the usual Familiar', async () => {
  for (const jev of [models(new Error('down')), models('9'), models('2', [])]) {
    expect(await classifierAddressee(jev)('Ask Printy', familiars, 1)).toBe(1)
  }
  // With no one else to choose, nothing is asked.
  const alone = models('2')
  expect(await classifierAddressee(alone)('Hi', familiars.slice(0, 1), 1)).toBe(
    1,
  )
  expect(alone.classify).not.toHaveBeenCalled()
})
