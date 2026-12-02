import { expect, test } from 'vitest'
import { insertWords } from './insert'

/** `[` and `]` mark what's selected, and `|` where the cursor ends up. */
test.each([
  ['[]', 'big|'],
  ['Hello []', 'Hello big|'],
  ['Hello[]', 'Hello big|'],
  ['Hello []world', 'Hello big |world'],
  ['Hello [small] world', 'Hello big| world'],
  ['Hello[].', 'Hello big|.'],
  ['Line\n[]', 'Line\nbig|'],
])('inserts into %j', (before, after) => {
  const start = before.indexOf('[')
  const end = before.indexOf(']') - 1
  const result = insertWords(before.replace(/[[\]]/g, ''), 'big', start, end)
  expect(
    `${result.text.slice(0, result.cursor)}|${result.text.slice(result.cursor)}`,
  ).toBe(after)
})
