import { jsonFile } from '@familiar-ai/core/node'

/**
 * Each Familiar's voice: a voice ID from the speech service's list. Kept
 * apart from the voice setting so a service the environment fixes still lets
 * voices be chosen. A Familiar without one speaks in the service's default.
 */
export type FamiliarVoices = {
  get(familiar: number): string | undefined
  /** Every Familiar's that has one, by its ID. */
  all(): Record<string, string>
  /** `null` goes back to the service's default. */
  set(familiar: number, voice: string | null): void
}

/**
 * The installation's voices, at `path`, or in memory without one. The daemon
 * holds its data directory's lock, so it's the file's only writer.
 */
export function familiarVoices(path?: string): FamiliarVoices {
  const file = jsonFile<Record<string, string>>(path, () => ({}))
  return {
    get: (familiar) => file.value[familiar],
    all: () => ({ ...file.value }),
    set: (familiar, voice) => {
      if (voice === null) {
        delete file.value[familiar]
      } else {
        file.value[familiar] = voice
      }
      file.save()
    },
  }
}
