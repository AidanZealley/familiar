import { expect, test } from 'vitest'
import { updateFor } from './updates'

test('offers only a newer version from the source Familiar runs', () => {
  const installed = { version: '0.42.0', source: 'release' as const }
  expect(updateFor(installed, { release: '0.43.0', main: 'x' })).toBe('0.43.0')
  expect(updateFor(installed, { release: '0.42.0', main: 'x' })).toBeUndefined()
  // Unknown yet, or a source checkout: nothing to offer.
  expect(updateFor(installed, { main: 'x' })).toBeUndefined()
  expect(updateFor(installed, undefined)).toBeUndefined()
  expect(updateFor(null, { release: '0.43.0' })).toBeUndefined()
})
