import type { Form, Question } from '@familiar-ai/client'
import { expect, test } from 'vitest'
import { repliesTo } from './replies'

const base = {
  id: 'q',
  familiar: 1 as unknown as Question['familiar'],
  callId: 'c',
  tool: 't',
  at: 0,
}
const asks = (form?: Form): Question => ({
  ...base,
  kind: 'elicitation',
  server: 'bench',
  message: 'Well?',
  ...(form && { form }),
})
const material: Form[number] = {
  name: 'material',
  type: 'choice',
  required: true,
  options: [
    { value: 'pla', label: 'PLA' },
    { value: 'abs', label: 'ABS' },
  ],
}
const decline = { label: 'Decline', answer: { action: 'decline' } }

test('approves or declines a call, or a yes or no', () => {
  expect(repliesTo({ ...base, kind: 'tool', arguments: {} })).toEqual({
    choices: [],
    usual: [{ label: 'Approve', answer: { action: 'accept' } }, decline],
  })
  expect(
    repliesTo(asks([{ name: 'go', type: 'boolean', required: true }]))
      ?.usual[0],
  ).toEqual({
    label: 'Approve',
    answer: { action: 'accept', content: { go: true } },
  })
})

test('answers a single choice with one of its options', () => {
  expect(repliesTo(asks([material]))).toEqual({
    choices: [
      {
        label: 'PLA',
        answer: { action: 'accept', content: { material: 'pla' } },
      },
      {
        label: 'ABS',
        answer: { action: 'accept', content: { material: 'abs' } },
      },
    ],
    usual: [decline],
  })
})

test('leaves typing, several fields and private values to the app', () => {
  const name: Form[number] = { name: 'name', type: 'string', required: true }
  expect(repliesTo(asks([name]))).toBeUndefined()
  expect(repliesTo(asks([material, name]))).toBeUndefined()
  expect(
    repliesTo({
      ...base,
      kind: 'private',
      plugin: 'Computer',
      message: 'Which?',
      form: [material],
    }),
  ).toBeUndefined()
})

test('only declines a form Familiar can’t show', () => {
  expect(repliesTo(asks())).toEqual({ choices: [], usual: [decline] })
})
