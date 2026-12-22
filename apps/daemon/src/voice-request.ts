import type { ClassifierQuestion } from '@earendil-works/pi-ai'
import type { Decide, DecisionAnswers, FamiliarId } from '@familiar-ai/core'

/** A Familiar someone could be speaking to. */
type Candidate = { id: number; name: string }

/**
 * What spoken words ask for: something done, something found out, or
 * nothing, just talk. It picks how the Familiar acknowledges them.
 */
export type RequestKind = 'act' | 'ask' | 'chat'

/**
 * What's understood of spoken words before a Familiar answers them. `chat`
 * is whether to keep listening after the reply, for a chat that these words
 * open or carry on.
 */
export type Understood = { familiar: number; kind: RequestKind; chat: boolean }

/**
 * Who of `familiars` spoken words are for, one named or else `usual`, the
 * Familiar the device speaks to by default, what they ask for, and whether
 * they open a chat or, `chatting` already, end it. Never rejects: anything
 * that goes wrong means `usual`, asked to find something out, as the
 * acknowledgment that fits anything, with any chat left as it was. `asked`
 * is what `usual` just said, when the words answer it.
 */
export type Understand = (
  text: string,
  familiars: readonly Candidate[],
  usual: number,
  chatting: boolean,
  asked?: string,
) => Promise<Understood>

/** How long understanding may hold up a spoken turn. */
const TIMEOUT = 2500

const KINDS: Record<RequestKind, string> = {
  act: "for something to be done, such as switching, setting, starting or sending something, even when put as a question ('can you…', 'could you…')",
  ask: 'to find something out or be told something, such as how something is going, a fact or the time',
  chat: 'nothing to be done or found out: a greeting, thanks or a remark',
}

/** Whether words said outside a chat open one. */
const OPENING: ClassifierQuestion = {
  type: 'choice',
  instructions:
    'Does the person want one reply, or to open a conversation that goes back and forth?',
  criteria: {
    once: 'one reply is enough: a question, a request or a remark, even one about a conversation or a message to pass on',
    chat: "they say they want to talk back and forth with the assistant, such as 'I want to discuss…', 'let's chat', 'can we talk about…' or 'help me think through…'",
  },
}

/** Whether words said in a chat end it. */
const CLOSING: ClassifierQuestion = {
  type: 'choice',
  instructions:
    'The person is in a spoken conversation with the assistant. Do these words end it?',
  criteria: {
    chat: "no: they ask, answer or add something, including a bare 'yes' or 'no', or thanks followed by more to talk about",
    once: "yes: they are finished, such as 'ok thanks, I'm done', 'that's all', 'goodbye' or only thanks, even with a last request; or the words are clearly not meant for the assistant, such as a television",
  },
}

const isKind = (value: string): value is RequestKind => value in KINDS

/**
 * Asks the workspace's decision model, in one call: which Familiar is
 * spoken to, a choice between their names with the usual Familiar also
 * meaning no one in particular, what's asked for, and whether a chat opens
 * or ends. Without one, the usual Familiar answers as if asked to find out,
 * and no chat opens.
 */
export function decidedUnderstanding(decide: Decide): Understand {
  return async (text, familiars, usual, chatting, asked) => {
    const fallback: Understood = {
      familiar: usual,
      kind: 'ask',
      chat: chatting,
    }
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
      exchange: chatting ? CLOSING : OPENING,
    }
    if (others.length) {
      questions.addressee = {
        type: 'choice',
        instructions:
          'Which assistant is the person speaking to? Speech recognition may mishear a name, so a word that sounds like one counts as it.' +
          (asked === undefined
            ? ''
            : ` They are answering ${usualOne.name}, whose last words are in \`answering\`. An assistant named in the answer, as in 'yes, send it to them', is who they're talking about, not to.`),
        criteria: Object.fromEntries([
          [
            String(usualOne.id),
            asked === undefined
              ? `${usualOne.name}: named, or no assistant is named`
              : `${usualOne.name}: they answer or go on talking to ${usualOne.name}, even if they mention another assistant or agree to have something passed on to one`,
          ],
          ...others.map(({ id, name }) => [
            String(id),
            asked === undefined
              ? `${name}: named, or a word that sounds like ${name}, as who to ask, tell or talk to`
              : `${name}: they turn to ${name} with something new, as in '${name}, …' or 'ask ${name} …', rather than answer ${usualOne.name}`,
          ]),
        ]),
      }
    }
    /** What `answers` understand, or the fallback for parts they don't. */
    const understood = (answers: DecisionAnswers | undefined): Understood => {
      const choice = (name: string) => {
        const answer = answers?.[name]
        return answer?.type === 'choice' ? answer.choice : undefined
      }
      const familiar = Number(choice('addressee'))
      const kind = choice('kind') ?? ''
      const exchange = choice('exchange')
      return {
        familiar: familiars.some(({ id }) => id === familiar)
          ? familiar
          : usual,
        kind: isKind(kind) ? kind : fallback.kind,
        chat:
          exchange === 'chat' || exchange === 'once'
            ? exchange === 'chat'
            : fallback.chat,
      }
    }
    // Charged to the Familiar the words are routed to: the usual one when
    // there are no answers.
    const answers = await decide(
      {
        state: {
          ...(asked !== undefined && { answering: asked }),
          spoken: text,
        },
        questions,
      },
      TIMEOUT,
      (answers) => understood(answers).familiar as FamiliarId,
    )
    return understood(answers)
  }
}
