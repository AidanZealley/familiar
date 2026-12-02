import { encryptedJsonFile } from '@familiar-ai/core/node'
import { z } from 'zod'

const Server = z.object({
  url: z
    .url({ protocol: /^https?$/, error: 'must be an http or https URL' })
    .optional(),
  token: z.string().trim().min(1).max(4096).optional(),
})

/**
 * Whether voice is on, which service it uses, and each service's own
 * details, kept while another is chosen or voice is off, so switching back
 * needs nothing entered again. OpenRouter needs none: it uses the key saved
 * for its models. The owner's own service is anything with OpenAI's audio
 * API, such as lipservice.
 */
export const VoiceSetting = z.object({
  on: z.boolean(),
  service: z.enum(['openrouter', 'server']),
  server: Server,
})
export type VoiceSetting = z.infer<typeof VoiceSetting>

const OFF: VoiceSetting = { on: false, service: 'openrouter', server: {} }

/** The first shape, one service at a time, read as the current one. */
const Earlier = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('off') }),
    z.object({ kind: z.literal('openrouter') }),
    z.object({ kind: z.literal('server'), ...Server.shape }),
  ])
  .transform((earlier): VoiceSetting =>
    earlier.kind === 'off'
      ? OFF
      : earlier.kind === 'openrouter'
        ? { ...OFF, on: true }
        : {
            on: true,
            service: 'server',
            server: { url: earlier.url, token: earlier.token },
          },
  )

const Saved = z.union([VoiceSetting, Earlier])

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
  return url
    ? VoiceSetting.parse({
        on: true,
        service: 'server',
        server: { url, token },
      })
    : undefined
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
  const file = encryptedJsonFile<unknown>(
    path,
    keyPath,
    'voice-setting',
    () => OFF,
  )
  return {
    get: () =>
      environment
        ? { setting: environment, fixed: true }
        : { setting: Saved.parse(file.value), fixed: false },
    set: (setting) => file.save(setting),
  }
}

/** A setting kept in memory, for tests and the demo. */
export function memoryVoiceSettings(
  setting: VoiceSetting = OFF,
): VoiceSettings {
  return {
    get: () => ({ setting, fixed: false }),
    set: (next) => {
      setting = next
    },
  }
}
