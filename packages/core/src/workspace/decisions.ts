import type { Context } from '@earendil-works/chord/context'
import type { JsonRepresentation } from '@earendil-works/chord/json'
import type {
  ClassifierAnswer,
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  Models,
  Usage,
} from '@earendil-works/pi-ai'
import {
  defineEntry,
  type Harness,
  type ModelRef,
} from '@earendil-works/pi-durable'
import { modelKey } from '../conversation/models.ts'
import { Familiars, type FamiliarId } from './familiars.ts'
import { ChosenDefaults } from './models.ts'

/**
 * Small decisions over fixed options, such as which Familiar spoken words
 * are for or which memories help with a message, asked of a classifier
 * model (Pi's `classify`). Only some providers offer one, so every use is
 * optional: each caller has its own answer for when there's none.
 *
 * The decision model is a workspace default, chosen with the chat and
 * memory defaults. Left unchosen, it's Jev if offered, else the first
 * offered; `null` chooses none. A chosen model no longer offered counts as
 * unchosen.
 */

/** A decision model the workspace may choose, as clients offer it. */
export type DecisionOption = { model: ModelRef; name: string }

export type DecisionAnswers = Record<string, ClassifierAnswer>

/**
 * Who a decision is for, so its call is charged to them: a Familiar, or how
 * to tell which from the answers, undefined if there were none.
 */
export type DecisionFor =
  FamiliarId | ((answers: DecisionAnswers | undefined) => FamiliarId)

/**
 * Answers to `context`'s questions from the workspace's decision model, or
 * undefined if it has none, or the call failed or took longer than
 * `timeout` ms. Never rejects. A call made is recorded in the upkeep
 * conversation of the Familiar it was `for` (see `DecisionEntry`).
 */
export type Decide = (
  context: ClassifierContext,
  timeout: number,
  forFamiliar: DecisionFor,
) => Promise<DecisionAnswers | undefined>

/** A decision call's spend: what it ran on, when, and its usage. */
export type DecisionData = {
  provider: string
  model: string
  /** When the call was made, in ms since the epoch. */
  at: number
  usage: JsonRepresentation<Usage>
}

/**
 * The record of one decision call, in its Familiar's upkeep conversation.
 * Display-only (no `model`), so no model ever sees it; only usage reads it.
 */
export const DecisionEntry = defineEntry<DecisionData>('familiar.decision')

/**
 * The decision models `models` offers now, with a credential for each.
 * Read once at open, like the chat models.
 */
export const offeredDecisionModels = async (models: Models) =>
  [...(await models.getAvailableOfType('classifier'))].sort(
    // Jev first: the one Familiar's decisions were tuned on.
    (a, b) => Number(b.id.includes('jev')) - Number(a.id.includes('jev')),
  )

const refOf = (model: ClassifierModel<ClassifierApi>): ModelRef => ({
  provider: model.provider,
  modelId: model.id,
})

/**
 * The decision models on offer, `offered` as `offeredDecisionModels` lists
 * them, and what a choice among them resolves to.
 */
export function decisionChoices(
  offered: readonly ClassifierModel<ClassifierApi>[],
) {
  const find = (model: ModelRef) =>
    offered.find((one) => modelKey(refOf(one)) === modelKey(model))

  /** The model `chosen` resolves to, as the module comment says. */
  const resolve = (chosen: ModelRef | null | undefined) =>
    chosen === null ? undefined : ((chosen && find(chosen)) ?? offered[0])

  return {
    resolve,
    options: offered.map((model): DecisionOption => ({
      model: refOf(model),
      name: model.name,
    })),
    /** What decisions run on for `chosen`; null for none. */
    modelOf: (chosen: ModelRef | null | undefined) => {
      const model = resolve(chosen)
      return model ? refOf(model) : null
    },
    /** `chosen`, if it's on offer or null. Throws a TypeError if not. */
    check: (chosen: ModelRef | null): ModelRef | null => {
      if (chosen && !find(chosen)) {
        throw new TypeError(
          `${modelKey(chosen)} isn't a decision model on offer.`,
        )
      }
      return chosen && { provider: chosen.provider, modelId: chosen.modelId }
    },
  }
}

export type DecisionChoices = ReturnType<typeof decisionChoices>

/** `Decide` on the decision model the workspace has chosen now. */
export function createDecide(
  harness: Harness,
  models: Pick<Models, 'classify'>,
  choices: DecisionChoices,
  context: Context,
): Decide {
  /** Appends the call's record to the upkeep of `familiar`, if it still has one. */
  const record = async (familiar: FamiliarId, data: DecisionData) => {
    const registry = await harness.snapshot(Familiars, context)
    const upkeep = registry?.familiars[familiar]?.upkeep
    if (upkeep === undefined) {
      return
    }
    // Only `kind` and `data`, so Pi appends it at once, even mid-run.
    await (
      await harness.conversation(upkeep, context)
    )?.submit(
      { type: 'write', entry: { kind: DecisionEntry.kind, data } },
      context,
    )
  }

  return async (question, timeout, forFamiliar) => {
    try {
      const chosen = await harness.snapshot(ChosenDefaults, context)
      const model = choices.resolve(chosen?.decision)
      if (!model) {
        return undefined
      }
      const result = await models.classify(model, question, {
        signal: AbortSignal.timeout(timeout),
      })
      // An error or abort comes back as a result, not a rejection.
      const answers = result.stopReason === 'stop' ? result.answers : undefined
      // Spend is only reported: a lost record never costs the answer.
      if (result.usage) {
        await record(
          typeof forFamiliar === 'function'
            ? forFamiliar(answers)
            : forFamiliar,
          {
            provider: result.provider,
            model: result.model,
            at: result.timestamp,
            usage: result.usage as JsonRepresentation<Usage>,
          },
        ).catch(() => {})
      }
      return answers
    } catch {
      return undefined
    }
  }
}
