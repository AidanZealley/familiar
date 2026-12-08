import type { ClassifierApi, ClassifierModel } from '@earendil-works/pi-ai'
import { expect, test } from 'vitest'
import { decisionChoices } from './decisions.ts'

const model = (id: string) =>
  ({ id, name: id, provider: 'openrouter' }) as ClassifierModel<ClassifierApi>
const ref = (modelId: string) => ({ provider: 'openrouter', modelId })

test('decisions run on the model chosen, else the first offered; none when chosen so, or nothing is offered', () => {
  const choices = decisionChoices([model('jev'), model('other')])
  expect(choices.modelOf(undefined)).toEqual(ref('jev'))
  expect(choices.modelOf(ref('other'))).toEqual(ref('other'))
  // No longer offered, as when its key is removed: back to the first.
  expect(choices.modelOf(ref('gone'))).toEqual(ref('jev'))
  expect(choices.modelOf(null)).toBeNull()
  expect(decisionChoices([]).modelOf(undefined)).toBeNull()
  expect(() => choices.check(ref('gone'))).toThrow(TypeError)
})
