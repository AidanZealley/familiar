import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HIDDEN_MS, pagePresence } from './presence'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function testPage(state: DocumentVisibilityState = 'visible') {
  const page = Object.assign(new EventTarget(), { visibilityState: state })
  const presence = pagePresence(page as unknown as Document)
  const heard: boolean[] = []
  presence.subscribe((present) => heard.push(present))
  return {
    presence,
    heard,
    show: (state: DocumentVisibilityState) => {
      page.visibilityState = state
      page.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

test('a page is away only once hidden for a while, and back as soon as it is shown', () => {
  const { heard, show } = testPage()
  show('hidden')
  vi.advanceTimersByTime(HIDDEN_MS - 1)
  show('visible')
  vi.advanceTimersByTime(HIDDEN_MS)
  expect(heard).toEqual([])

  show('hidden')
  vi.advanceTimersByTime(HIDDEN_MS)
  expect(heard).toEqual([false])
  show('visible')
  expect(heard).toEqual([false, true])
})

test('a page opened in the background is away after as long', () => {
  const { presence } = testPage('hidden')
  expect(presence.getState()).toBe(true)
  vi.advanceTimersByTime(HIDDEN_MS)
  expect(presence.getState()).toBe(false)
})

test('a page frozen while hidden, so its timer never ran, connects afresh', () => {
  const { heard, show } = testPage()
  show('hidden')
  vi.setSystemTime(Date.now() + HIDDEN_MS)
  show('visible')
  expect(heard).toEqual([false, true])
})
