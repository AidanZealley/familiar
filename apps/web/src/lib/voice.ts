import { entryOf } from '@familiar-ai/client'
import { queryOptions } from '@tanstack/react-query'
import { check } from './http'

/** Where speech goes, as the daemon shows it: never a key or token. */
export type VoiceService = 'openrouter' | 'server'

/**
 * Whether voice is on, which service it uses, and each service's details,
 * kept while another is chosen or voice is off.
 */
export type VoiceSetting = {
  on: boolean
  service: VoiceService
  server: { url?: string; hasToken: boolean }
}

export type VoiceState = {
  setting: VoiceSetting
  /** Set by the daemon's environment, so it can't be changed here. */
  fixed: boolean
  /** Whether dictating and reading aloud work, as far as Familiar can tell. */
  ready: boolean
  /** Why not, when they don't. */
  problem?: string
}

/**
 * What saving sends. An empty address clears it; a token left out is kept,
 * and `null` removes it.
 */
export type VoiceChange = {
  on: boolean
  service: VoiceService
  server: { url: string; token?: string | null }
}

/** The voice setting, or null where the daemon has none, such as a demo's. */
export const voiceQuery = queryOptions({
  queryKey: ['voice'],
  queryFn: async () => {
    const response = await fetch('/api/voice')
    if (response.status === 404) {
      return null
    }
    await check(response)
    return (await response.json()) as VoiceState
  },
})

export async function saveVoice(change: VoiceChange) {
  const response = await fetch('/api/voice', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  })
  await check(response)
  return (await response.json()) as VoiceState
}

/** Says something, then hears it: what was heard, or why it failed. */
export async function testVoice() {
  const response = await fetch('/api/voice/test', { method: 'POST' })
  await check(response)
  return ((await response.json()) as { heard: string }).heard
}

/** The words in a recording. The daemon favours the Familiars' names. */
export async function transcribe(recording: Blob, signal: AbortSignal) {
  const body = new FormData()
  body.set('file', recording, 'recording')
  const response = await fetch('/api/voice/transcriptions', {
    method: 'POST',
    body,
    signal,
  })
  await check(response)
  return ((await response.json()) as { text: string }).text.trim()
}

/** Where a run of replies, items `first` to `last`, is read aloud. */
export const speechUrl = (room: number, first: string, last: string) =>
  `/api/voice/rooms/${room}/speech?${new URLSearchParams({
    from: String(entryOf(first)),
    to: String(entryOf(last)),
  })}`
