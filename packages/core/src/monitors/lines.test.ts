import { expect, test } from 'vitest'
import { linesAbout, valueLines } from './lines.ts'

test('short device names prioritise webhook matches and overlapping text excerpts appear once', () => {
  const values = ['lamp', 'TV', 'fan'].map((value) => ({ value, at: 0 }))
  expect(valueLines(values, 100, 'tv')).toBe('"TV"\n"lamp"\n"fan"')
  expect(valueLines(values, 100, 'tv', true)).toBe('"TV"')
  expect(linesAbout('TV\n1\n2\nTV\n4\n5\n6\n7\n8\nTV', 'tv')).toBe(
    'TV\n1\n2\nTV\n4\n5\n…\n7\n8\nTV',
  )
})
