import type { Models, ModelThinkingLevel } from '@earendil-works/pi-ai'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { defineDocFamily, type ModelRef } from '@earendil-works/pi-durable'

/**
 * A model the installation offers, and the reasoning level it starts on.
 * Chats switch between these, and memory's calls may run on one.
 */
export type ModelChoice = {
  model: ModelRef
  thinkingLevel: ModelThinkingLevel
  /**
   * Whether this choice takes the place of `model`, such as an earlier
   * version the host no longer offers. At the next open, whatever chose that
   * model moves to this one (see `replaceModels`).
   */
  replaces?: (model: ModelRef) => boolean
}

/**
 * A model someone chose for a job, and the reasoning level they chose for
 * it, if any: without one, it runs at the job's default level for that
 * model (see workspace/models.ts).
 */
export type ModelSetting = ModelRef & { thinkingLevel?: ModelThinkingLevel }

/** A model choice as clients offer it: its name and the levels it supports. */
export type ModelOption = Omit<ModelChoice, 'replaces'> & {
  name: string
  thinkingLevels: ModelThinkingLevel[]
}

/** A change of model or level the model choices refuse; nothing was changed. */
export class ModelError extends Error {}

/** How Pi keys a model, e.g. in `compaction.modelOverrides`. */
export const modelKey = (model: ModelRef) =>
  `${model.provider}/${model.modelId}`

/** The model `modelKey` made `key` from; only model IDs may hold a slash. */
export const modelOfKey = (key: string): ModelRef => {
  const slash = key.indexOf('/')
  return { provider: key.slice(0, slash), modelId: key.slice(slash + 1) }
}

/**
 * The level last picked for each model choice, by `modelKey`. Only models whose
 * level was changed are here; the rest start on their own default.
 */
export type ThinkingLevelsState = Record<string, ModelThinkingLevel>

export const ThinkingLevels = defineDocFamily<ThinkingLevelsState, null>({
  kind: 'familiar.thinking-levels',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true, // small: always store it whole
})

/** The model choices that `models` knows, with what clients show for each. */
export function modelOptions(
  models: Models,
  modelChoices: readonly ModelChoice[],
): ModelOption[] {
  return modelChoices.map(({ model: ref, thinkingLevel }) => {
    const model = models.getModel(ref.provider, ref.modelId)
    if (!model) {
      throw new Error(`${modelKey(ref)} is not in the catalog.`)
    }
    return {
      model: ref,
      thinkingLevel,
      name: model.name,
      thinkingLevels: getSupportedThinkingLevels(model),
    }
  })
}

/** `model`'s choice, or undefined if it isn't one. */
export const findModelChoice = <T extends Pick<ModelChoice, 'model'>>(
  modelChoices: readonly T[],
  model: ModelRef | undefined,
) =>
  model &&
  modelChoices.find((choice) => modelKey(choice.model) === modelKey(model))
