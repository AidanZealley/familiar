import { afterEach, expect, test, vi } from 'vitest'
import { reloadFor, updateFor, type UpdateInfo } from './updates'

afterEach(() => vi.unstubAllEnvs())

const running = (version?: string): UpdateInfo => ({
  installed: version ? { version, source: 'release' } : null,
  service: true,
  last: null,
  started: '2026-01-01T00:00:00.000Z',
})

test('asks for a reload once Familiar runs another version than the page', () => {
  vi.stubEnv('FAMILIAR_VERSION', '0.42.0')
  // Even when this is the first the page hears of any version.
  expect(reloadFor(running('0.43.0'))).toBe('0.43.0')
  expect(reloadFor(running('0.42.0'))).toBeUndefined()
})

test('never asks for a reload where there is no version to compare', () => {
  vi.stubEnv('FAMILIAR_VERSION', '0.42.0')
  // A source checkout, and a host that updates itself.
  expect(reloadFor(running())).toBeUndefined()
  expect(reloadFor(null)).toBeUndefined()
  // A page that isn't a release's, such as a dev server's.
  vi.stubEnv('FAMILIAR_VERSION', '')
  expect(reloadFor(running('0.43.0'))).toBeUndefined()
})

test('offers only a newer version from the source Familiar runs', () => {
  const installed = { version: '0.42.0', source: 'release' as const }
  expect(updateFor(installed, { release: '0.43.0', main: 'x' })).toBe('0.43.0')
  expect(updateFor(installed, { release: '0.42.0', main: 'x' })).toBeUndefined()
  // Unknown yet, or a source checkout: nothing to offer.
  expect(updateFor(installed, { main: 'x' })).toBeUndefined()
  expect(updateFor(installed, undefined)).toBeUndefined()
  expect(updateFor(null, { release: '0.43.0' })).toBeUndefined()
})
