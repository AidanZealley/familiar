import { queryOptions } from '@tanstack/react-query'
import { check } from './http'

/** Whether the daemon has a voice service. It's set when the daemon starts. */
export const voiceQuery = queryOptions({
  queryKey: ['voice'],
  queryFn: async () => {
    const response = await fetch('/api/voice')
    if (response.status === 404) {
      return false
    }
    await check(response)
    return true
  },
  staleTime: Infinity,
})

/** The words in a recording. `names` are favoured over words they sound like. */
export async function transcribe(
  recording: Blob,
  names: readonly string[],
  signal: AbortSignal,
) {
  const body = new FormData()
  body.set('file', recording, 'recording')
  for (const name of names) {
    body.append('keyterm', name.slice(0, 50))
  }
  const response = await fetch('/api/voice/transcriptions', {
    method: 'POST',
    body,
    signal,
  })
  await check(response)
  return ((await response.json()) as { text: string }).text.trim()
}
