import type {
  ClassifierApi,
  ClassifierModel,
  ClassifierQuestion,
  Models,
} from '@earendil-works/pi-ai'

/** A Familiar someone could be speaking to. */
type Candidate = { id: number; name: string }

/**
 * What spoken words ask for: something done, something found out, or
 * nothing, just talk. It picks how the Familiar acknowledges them.
 */
export type RequestKind = 'act' | 'ask' | 'chat'

/** What's understood of spoken words before a Familiar answers them. */
export type Understood = { familiar: number; kind: RequestKind }

/**
 * Who of `familiars` spoken words are for, one named or else `usual`, the
 * Familiar the device speaks to by default, and what they ask for. Never
 * rejects: anything that goes wrong means `usual`, asked to find something
 * out, as the acknowledgment that fits anything.
 */
export type Understand = (
  text: string,
  familiars: readonly Candidate[],
  usual: number,
) => Promise<Understood>

/** How long understanding may hold up a spoken turn. */
const TIMEOUT = 2500

const KINDS: Record<RequestKind, string> = {
  act: "for something to be done, such as switching, setting, starting or sending something, even when put as a question ('can you…', 'could you…')",
  ask: 'to find something out or be told something, such as how something is going, a fact or the time',
  chat: 'nothing to be done or found out: a greeting, thanks or a remark',
}

const isKind = (value: string): value is RequestKind => value in KINDS

/**
 * Asks a classifier model, Jev's where the owner's keys reach one, in one
 * call: which Familiar is spoken to, a choice between their names with the
 * usual Familiar also meaning no one in particular, and what's asked for.
 * Without a classifier, the usual Familiar answers as if asked to find out.
 */
export function classifierUnderstanding(
  models: Pick<Models, 'getAvailableOfType' | 'classify'>,
): Understand {
  // Until a setting chooses it: Jev if offered, else any classifier.
  const pick = async (): Promise<
    ClassifierModel<ClassifierApi> | undefined
  > => {
    const offered = await models.getAvailableOfType('classifier')
    return offered.find(({ id }) => id.includes('jev')) ?? offered[0]
  }

  return async (text, familiars, usual) => {
    const fallback: Understood = { familiar: usual, kind: 'ask' }
    const usualOne = familiars.find(({ id }) => id === usual)
    if (!usualOne) {
      return fallback
    }
    const others = familiars.filter(({ id }) => id !== usual)
    const questions: Record<string, ClassifierQuestion> = {
      kind: {
        type: 'choice',
        instructions: 'What is the person asking for?',
        criteria: KINDS,
      },
    }
    if (others.length) {
      questions.addressee = {
        type: 'choice',
        instructions:
          'Which assistant is the person speaking to? Speech recognition may mishear a name, so a word that sounds like one counts as it.',
        criteria: Object.fromEntries([
          [
            String(usualOne.id),
            `${usualOne.name}: named, or no assistant is named`,
          ],
          ...others.map(({ id, name }) => [
            String(id),
            `${name}: named, or a word that sounds like ${name}, as who to ask, tell or talk to`,
          ]),
        ]),
      }
    }
    try {
      const model = await pick()
      if (!model) {
        return fallback
      }
      const { answers } = await models.classify(
        model,
        { state: { spoken: text }, questions },
        { signal: AbortSignal.timeout(TIMEOUT) },
      )
      const choice = (name: string) => {
        const answer = answers[name]
        return answer?.type === 'choice' ? answer.choice : undefined
      }
      const familiar = Number(choice('addressee'))
      const kind = choice('kind') ?? ''
      return {
        familiar: familiars.some(({ id }) => id === familiar)
          ? familiar
          : usual,
        kind: isKind(kind) ? kind : fallback.kind,
      }
    } catch {
      return fallback
    }
  }
}
