import { encryptedJsonFile } from '@familiar-ai/core/node'
import { z } from 'zod'

/**
 * Where speech goes: nowhere, OpenRouter with the key saved for its models,
 * or a service with OpenAI's audio API, such as lipservice, at `url`.
 */
export const VoiceSetting = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('off') }),
  z.object({ kind: z.literal('openrouter') }),
  z.object({
    kind: z.literal('server'),
    url: z.url({ protocol: /^https?$/, error: 'must be an http or https URL' }),
    token: z.string().trim().min(1).max(4096).optional(),
  }),
])
export type VoiceSetting = z.infer<typeof VoiceSetting>

/**
 * The voice setting, read live so a change applies to the next request.
 * `fixed` when the environment sets it, which saving can't change.
 */
export type VoiceSettings = {
  get(): { setting: VoiceSetting; fixed: boolean }
  set(setting: VoiceSetting): void
}

/**
 * The service the environment names, which wins over the saved setting so a
 * development daemon can point at its own.
 */
export function environmentVoice(
  env: NodeJS.ProcessEnv = process.env,
): VoiceSetting | undefined {
  const { FAMILIAR_VOICE_URL: url, FAMILIAR_VOICE_TOKEN: token } = env
  return url ? VoiceSetting.parse({ kind: 'server', url, token }) : undefined
}

/**
 * The installation's setting, encrypted beside its other secrets since a
 * service's token is one. The daemon holds its data directory's lock, so
 * it's the file's only writer.
 */
export function fileVoiceSettings(
  path: string,
  keyPath: string,
  environment = environmentVoice(),
): VoiceSettings {
  const file = encryptedJsonFile<VoiceSetting>(
    path,
    keyPath,
    'voice-setting',
    () => ({ kind: 'off' }),
  )
  return {
    get: () =>
      environment
        ? { setting: environment, fixed: true }
        : { setting: VoiceSetting.parse(file.value), fixed: false },
    set: (setting) => file.save(setting),
  }
}

/** A setting kept in memory, for tests and the demo. */
export function memoryVoiceSettings(
  setting: VoiceSetting = { kind: 'off' },
): VoiceSettings {
  return {
    get: () => ({ setting, fixed: false }),
    set: (next) => {
      setting = next
    },
  }
}
