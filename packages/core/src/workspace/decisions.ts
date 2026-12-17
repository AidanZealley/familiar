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
 * conversation of the Familiar it was `for` (see `DecisionEntry`), or as a
 * `ProactiveEntry` when it's proactive: one of monitors' triage calls,
 * made only if `admit`, asked once the model is found, says it may be.
 */
export type Decide = (
  context: ClassifierContext,
  timeout: number,
  forFamiliar: DecisionFor,
  /** Monitors' cap, for a proactive call. */
  admit?: () => Promise<boolean>,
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
 * The record of one proactive call: a monitor's triage, a judgement turn
 * writing its notice, or an automatic monitor's set-up step (with every
 * request it made). Like `DecisionEntry`, display-only, in the upkeep of
 * the Familiar it was for; the cap on proactive calls counts these.
 */
export const ProactiveEntry = defineEntry<ProactiveData>('familiar.proactive')

/** A proactive call's spend, and which call it was. */
export type ProactiveData = DecisionData & {
  call: 'triage' | 'judgement' | 'setup'
}

/**
 * Appends a call's record to the upkeep of `familiar`, if it still has one.
 * Only `kind` and `data`, so Pi appends it at once, even mid-run.
 */
export async function recordCall(
  harness: Harness,
  familiar: FamiliarId,
  entry:
    | { kind: typeof DecisionEntry.kind; data: DecisionData }
    | { kind: typeof ProactiveEntry.kind; data: ProactiveData },
  context: Context,
) {
  const registry = await harness.snapshot(Familiars, context)
  const upkeep = registry?.familiars[familiar]?.upkeep
  if (upkeep === undefined) {
    return
  }
  await (
    await harness.conversation(upkeep, context)
  )?.submit({ type: 'write', entry }, context)
}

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

/** A call's usage when its service reported none. */
export const NO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

/** `Decide` on the decision model the workspace has chosen now. */
export function createDecide(
  harness: Harness,
  models: Pick<Models, 'classify'>,
  choices: DecisionChoices,
  context: Context,
): Decide {
  return async (question, timeout, forFamiliar, admit) => {
    const proactive = admit !== undefined
    try {
      const chosen = await harness.snapshot(ChosenDefaults, context)
      const model = choices.resolve(chosen?.decision)
      if (!model || (admit && !(await admit()))) {
        return undefined
      }
      const result = await models.classify(model, question, {
        signal: AbortSignal.timeout(timeout),
      })
      // An error or abort comes back as a result, not a rejection.
      const answers = result.stopReason === 'stop' ? result.answers : undefined
      // Spend is only reported: a lost record never costs the answer. A
      // proactive call is recorded even with no usage: the cap counts calls.
      if (result.usage || proactive) {
        const data: DecisionData = {
          provider: result.provider,
          model: result.model,
          at: result.timestamp,
          usage: (result.usage ?? NO_USAGE) as JsonRepresentation<Usage>,
        }
        await recordCall(
          harness,
          typeof forFamiliar === 'function'
            ? forFamiliar(answers)
            : forFamiliar,
          proactive
            ? {
                kind: ProactiveEntry.kind,
                data: { ...data, call: 'triage' as const },
              }
            : { kind: DecisionEntry.kind, data },
          context,
        ).catch(() => {})
      }
      return answers
    } catch {
      return undefined
    }
  }
}
