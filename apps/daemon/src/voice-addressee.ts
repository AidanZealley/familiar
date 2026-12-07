import type {
  ClassifierApi,
  ClassifierModel,
  Models,
} from '@earendil-works/pi-ai'

/** A Familiar someone could be speaking to. */
type Candidate = { id: number; name: string }

/**
 * Which of `familiars` spoken words are for: one named, or else `usual`, the
 * Familiar the device speaks to by default. Never rejects: anything that
 * goes wrong means `usual`.
 */
export type Addressee = (
  text: string,
  familiars: readonly Candidate[],
  usual: number,
) => Promise<number>

/** How long the choice may hold up a spoken turn before `usual` answers. */
const TIMEOUT = 2500

/**
 * Asks a classifier model, Jev's where the owner's keys reach one, which
 * Familiar is being spoken to: one choice between their names, with the
 * usual Familiar also meaning no one in particular. Without a classifier,
 * the usual Familiar always answers.
 */
export function classifierAddressee(
  models: Pick<Models, 'getAvailableOfType' | 'classify'>,
): Addressee {
  // Until a setting chooses it: Jev if offered, else any classifier.
  const pick = async (): Promise<
    ClassifierModel<ClassifierApi> | undefined
  > => {
    const offered = await models.getAvailableOfType('classifier')
    return offered.find(({ id }) => id.includes('jev')) ?? offered[0]
  }

  return async (text, familiars, usual) => {
    const others = familiars.filter(({ id }) => id !== usual)
    const fallback = familiars.find(({ id }) => id === usual)
    if (!fallback || others.length === 0) {
      return usual
    }
    try {
      const model = await pick()
      if (!model) {
        return usual
      }
      const result = await models.classify(
        model,
        {
          state: { spoken: text },
          questions: {
            addressee: {
              type: 'choice',
              instructions:
                'Which assistant is the person speaking to? Speech recognition may mishear a name, so a word that sounds like one counts as it.',
              criteria: Object.fromEntries([
                [
                  String(fallback.id),
                  `${fallback.name}: named, or no assistant is named`,
                ],
                ...others.map(({ id, name }) => [
                  String(id),
                  `${name}: named, or a word that sounds like ${name}, as who to ask, tell or talk to`,
                ]),
              ]),
            },
          },
        },
        { signal: AbortSignal.timeout(TIMEOUT) },
      )
      const answer = result.answers.addressee
      const chosen = answer?.type === 'choice' ? Number(answer.choice) : NaN
      return familiars.some(({ id }) => id === chosen) ? chosen : usual
    } catch {
      return usual
    }
  }
}
