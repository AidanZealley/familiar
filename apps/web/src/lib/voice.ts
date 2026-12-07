import { queryOptions } from '@tanstack/react-query'
import { queryClient } from './familiar'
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
  /** Whether dictating works, as far as Familiar can tell. */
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

/** A voice the speech service offers. */
export type Voice = { id: string; name: string }

/**
 * What choosing a Familiar's voice needs, in one: whether this daemon has
 * voice at all, whether it's on, why it isn't working, or the service's
 * voices (none where it can't list them) and each Familiar's choice, by ID.
 */
export type VoiceChoices =
  | { kind: 'unavailable' }
  | { kind: 'off' }
  | { kind: 'broken'; problem?: string }
  | { kind: 'ready'; voices: Voice[]; chosen: Record<string, string> }

const json = async <T>(path: string) => {
  const response = await fetch(path)
  await check(response)
  return (await response.json()) as T
}

/** Under `voiceQuery`'s key, so changing the setting refreshes it. */
export const voiceChoicesQuery = queryOptions({
  queryKey: ['voice', 'choices'],
  queryFn: async (): Promise<VoiceChoices> => {
    const state = await queryClient.fetchQuery(voiceQuery)
    if (!state) {
      return { kind: 'unavailable' }
    }
    if (!state.setting.on) {
      return { kind: 'off' }
    }
    if (!state.ready) {
      return { kind: 'broken', problem: state.problem }
    }
    const [voices, chosen] = await Promise.all([
      json<Voice[]>('/api/voice/voices'),
      json<Record<string, string>>('/api/voice/familiars'),
    ])
    return { kind: 'ready', voices, chosen }
  },
})

export async function saveFamiliarVoice(
  familiar: number,
  voice: string | null,
) {
  const response = await fetch(`/api/voice/familiars/${familiar}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice }),
  })
  await check(response)
}

/**
 * Words to say: as a Familiar, in its voice, or in a voice to try it, or
 * else in the service's default.
 */
export type SpeechRequest = { text: string } & (
  { familiar: number } | { voice?: string }
)

/** `request` as MP3. */
export async function speech(request: SpeechRequest, signal: AbortSignal) {
  const response = await fetch('/api/voice/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  await check(response)
  return response.blob()
}
