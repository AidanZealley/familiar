import { afterEach, expect, test, vi } from 'vitest'
import { talkFromDisplay } from './displays'

afterEach(() => void vi.unstubAllGlobals())

test('talking gives up on a daemon it has lost, and says why it was refused', async () => {
  const limit = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal)
  // As `fetch` does, it settles only once its signal says to.
  vi.stubGlobal(
    'fetch',
    (_: string, { signal }: { signal?: AbortSignal }) =>
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason)),
      ),
  )
  const lost = talkFromDisplay('a', 1)
  limit.abort()
  await expect(lost).rejects.toThrow("Can't reach Familiar.")

  const refuse = vi.fn(async () =>
    Response.json({ error: 'The speaker here is busy.' }, { status: 409 }),
  )
  vi.stubGlobal('fetch', refuse)
  await expect(talkFromDisplay('a', 7)).rejects.toThrow('is busy')
  expect(refuse).toHaveBeenCalledWith(
    '/api/displays/a/talk',
    expect.objectContaining({ body: '{"familiar":7}' }),
  )
})
