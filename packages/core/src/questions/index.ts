import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import * as schema from '@earendil-works/pi-schema'
import {
  defineDoc,
  defineExtension,
  defineSignal,
  hook,
  ToolTask,
  type ConversationId,
  type Harness,
  type JsonObject,
  type RegistrySnapshot,
  type TaskId,
  type Tx,
} from '@earendil-works/pi-durable'
import {
  toolSettingsOf,
  ToolSettingsDocument,
} from '../connections/tool-settings.ts'
import type { Connection } from '../connections/index.ts'
import { mcpExtensionName } from '../mcp/connection.ts'
import { jobOf, Jobs, type JobId } from '../jobs/jobs.ts'
import type { Notify } from '../notify.ts'
import { pluginExtensionName, type FamiliarTool } from '../plugins/index.ts'
import { runOrigin } from '../rooms/status.ts'
import {
  Familiars,
  familiarIn,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { formProblem, type Form, type FormContent } from './form.ts'

/**
 * Questions for the person while a Familiar works: Familiar asking before a
 * connection's tool runs, and an MCP server asking mid-call (elicitation).
 * This is the one owner of what's pending, kept in a document so clients see
 * it through the same streams as the rest of a turn. A question lives only
 * as long as what's waiting for it.
 *
 * - **Before a tool runs**, the call sleeps in Pi, so nothing runs while it
 *   waits, and a restart finds the same question. The document holds the
 *   answer; the `Answered` signal only wakes the call to read it. A wake lost
 *   to a crash is made up for by opening, when Pi reruns every sleeping gate.
 * - **Mid-call**, for a server or a plugin's tool, the asking code waits in
 *   memory, so a restart ends the question with it, and the call is reported
 *   to the model as interrupted.
 */

export type { Form, FormContent, FormField } from './form.ts'
export { parseForm } from './form.ts'

export type Question = {
  /** A tool approval's is its call's task ID in Pi. */
  id: string
  /** Whose it is. */
  familiar: FamiliarId
  /** The background job that's waiting, if it isn't its chat. */
  job?: JobId
  /** The call it's about, as the model made it. */
  callId: string
  /** The tool called, by its name in Pi, such as `mcp__topsail__start_print`. */
  tool: string
  /** When it was asked, in ms since the epoch. */
  at: number
} & (
  | {
      /** Familiar asking whether to run the call: approve or decline. */
      kind: 'tool'
      arguments: JsonObject
    }
  | {
      /** An MCP server asking mid-call. */
      kind: 'elicitation'
      server: string
      message: string
      /** Undefined for a form Familiar can't show, which can only be declined. */
      form?: Form
    }
  | {
      /**
       * A plugin's tool asking for values only it gets, such as a password.
       * They go to the waiting tool, never into the stored answer.
       */
      kind: 'private'
      /** The plugin's title, else its name: for the person. */
      plugin: string
      message: string
      form: Form
    }
)

/** A question as asked: by the conversation waiting, which says whose it is. */
type Draft<Q> = Q extends Question
  ? Omit<Q, 'id' | 'at' | 'familiar' | 'job'> & { conversation: ConversationId }
  : never

/** What running code asks and waits on, before it has an ID and a time. */
export type QuestionDraft = Draft<Exclude<Question, { kind: 'tool' }>>

export type Answer =
  { action: 'accept'; content?: FormContent } | { action: 'decline' }

/**
 * How a question ended: the person's answer, or `moved-on` when they sent
 * the Familiar a new message instead (see `declineWaiting`).
 */
export type Outcome = Answer | { action: 'moved-on' }

type Pending = Question & { answer?: Outcome }

/** What's waiting for the person, by question ID. */
export const Questions = defineDoc<Record<string, Pending>>({
  kind: 'familiar.questions',
  version: 1,
  scope: 'session',
  initial: () => ({}),
  checkpointWhen: () => true, // small: always store it whole
})

/** Wakes a call sleeping until its question has an answer, which it then reads. */
const Answered = defineSignal({
  name: 'familiar.question-answered',
  version: 1,
  schema: schema.nul(),
})
const ANSWER = 'answer'

/** Whether the call an approval is for has ended, so nothing will read it. */
async function callEnded(tx: Tx, { id }: Question) {
  const task = await tx.task(Number(id) as TaskId)
  return !task || task.state.status === 'terminal'
}

/**
 * What `familiar` waits for in `state`, oldest first, without the answers:
 * its chat's questions, or its background job's.
 */
export const pendingIn = (
  state: Readonly<Record<string, Pending>> | null | undefined,
  familiar: FamiliarId,
  job?: JobId,
): Question[] =>
  Object.values(state ?? {})
    .filter(
      (question) =>
        !question.answer &&
        question.familiar === familiar &&
        question.job === job,
    )
    .sort((a, b) => a.at - b.at)
    .map(({ answer: _, ...question }) => question as Question)

/** An answer that doesn't fit its question. */
export class QuestionError extends TypeError {}

/** An answer to a question that isn't waiting: answered, withdrawn or never asked. */
export class QuestionGone extends Error {}

/** `text` without `prefix`, or undefined if it doesn't start with it. */
const after = (text: string, prefix: string) =>
  text.startsWith(prefix) ? text.slice(prefix.length) : undefined

/**
 * The connection a tool of `registry` belongs to, and its name there.
 * Undefined for core's tools.
 */
export function connectionToolOf(registry: RegistrySnapshot, name: string) {
  for (const { extension, tool } of registry.tools()) {
    if (tool.name !== name) {
      continue
    }
    const annotations = (tool as FamiliarTool).annotations
    const plugin = after(extension.name, pluginExtensionName(''))
    if (plugin !== undefined) {
      const connection: Connection = { kind: 'plugin', name: plugin }
      return { connection, tool: name, annotations }
    }
    const server = after(extension.name, mcpExtensionName(''))
    const own = server && after(name, `mcp__${server}__`)
    if (server && own) {
      const connection: Connection = { kind: 'mcp', name: server }
      return { connection, tool: own, annotations }
    }
  }
  return undefined
}

/**
 * The person sent a message to `familiars` instead of answering: the
 * questions each one's chat waits on end as `moved-on`, so its turn goes on
 * to read the message rather than staying stuck behind them. In the commit
 * that posts it. A job doesn't hold the chat up, so its questions wait on.
 */
export async function declineWaiting(tx: Tx, familiars: readonly FamiliarId[]) {
  const questions = await tx.doc(Questions)
  for (const question of Object.values(questions)) {
    if (
      !question.answer &&
      question.job === undefined &&
      familiars.includes(question.familiar)
    ) {
      question.answer = { action: 'moved-on' }
    }
  }
}

const short = (text: string, length = 200) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text

export function createQuestions(
  harness: Harness,
  options: {
    registry: () => RegistrySnapshot
    notify?: Notify
    now?: () => number
  },
) {
  const context = BACKGROUND_CONTEXT

  // Each private question's slot while its `ask` waits: empty until the
  // commit that stores the accept fills it, and commits publish in order,
  // so `ask` never sees an accept without its values. An answer finds a
  // slot only while its `ask` is waiting, which deletes it as it stops
  // waiting, so values never outlive the wait. In memory only: a restart
  // ends the wait too.
  const privateValues = new Map<string, FormContent | undefined>()

  /** Whose question `conversation` asks. */
  const askedBy = async (tx: Tx, conversation: ConversationId) => {
    const familiar = familiarIn(await tx.doc(Familiars), conversation)
    const job = await jobOf(tx, conversation)
    return {
      familiar: familiar ?? conversation,
      ...(job && { job: job.id }),
    }
  }

  /** Tells the person, through the host, where to answer. */
  const announce = async (question: Question) => {
    const { name, room } = await harness.commit(async (tx) => {
      const familiars = await tx.doc(Familiars)
      return {
        name: familiars.familiars[question.familiar]?.name ?? 'A Familiar',
        // Its job's room, or the one its run is replying in, if any.
        room:
          question.job === undefined
            ? (await runOrigin(tx, question.familiar))?.room
            : (await tx.doc(Jobs))[question.familiar]?.room,
      }
    }, context)
    await options.notify?.({
      title: `${name} needs your OK`,
      body: short(
        question.kind === 'tool' ? `Run ${question.tool}?` : question.message,
      ),
      url: room === undefined ? '/' : `/room/${room}`,
    })
  }

  /**
   * Asks the person and waits for their answer. Cancelling `context` stops
   * waiting and withdraws the question. An accepted private question returns
   * its values here; they're never stored.
   */
  const ask = async (
    { conversation, ...draft }: QuestionDraft,
    waiting: Context,
  ) => {
    waiting.abortSignal?.throwIfAborted()
    const question = await harness.commit(async (tx) => {
      const questions = await tx.doc(Questions)
      const question = {
        ...draft,
        ...(await askedBy(tx, conversation)),
        id: crypto.randomUUID(),
        at: (options.now ?? Date.now)(),
      } as Question
      questions[question.id] = question
      return question
    }, context)
    if (question.kind === 'private') {
      privateValues.set(question.id, undefined)
    }
    void announce(question).catch(() => {})
    // Fails only as the workspace closes, when no answer can commit either.
    const watch = (await harness.watchDoc(Questions, context))!
    try {
      const outcome = await new Promise<Outcome>((resolve, reject) => {
        const check = (state: Readonly<Record<string, Pending>> | null) => {
          const current = state?.[question.id]
          if (current?.answer) {
            resolve(current.answer)
          } else if (!current) {
            reject(new Error('The question was withdrawn.'))
          }
        }
        const signal = waiting.abortSignal
        signal?.throwIfAborted()
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
        void watch.closed.then(() =>
          reject(new Error('The workspace closed before an answer came.')),
        )
        // Each call delivers the newest value, which `value` then holds.
        watch.start(async () => check(watch.value))
        check(watch.value)
      })
      const values = privateValues.get(question.id)
      return values && outcome.action === 'accept'
        ? ({ action: 'accept', content: values } satisfies Outcome)
        : outcome
    } finally {
      privateValues.delete(question.id)
      await watch.stop()
      await harness
        .commit(async (tx) => {
          delete (await tx.doc(Questions))[question.id]
        }, context)
        .catch(() => {}) // closing: the next open clears it
    }
  }

  /**
   * Gives `familiar`'s question `id` its answer. Throws QuestionGone when
   * it isn't waiting, and a QuestionError when the answer doesn't fit it.
   * A private question's values go to its waiting `ask`; its stored answer
   * is the action alone.
   */
  const answer = (familiar: FamiliarId, id: string, answer: Answer) =>
    harness.commit(async (tx) => {
      const question = (await tx.doc(Questions))[id]
      if (!question || question.familiar !== familiar || question.answer) {
        throw new QuestionGone('That question is no longer waiting.')
      }
      if (answer.action === 'accept') {
        const problem =
          question.kind === 'tool'
            ? answer.content === undefined
              ? undefined
              : 'Approving a call takes no content.'
            : question.form
              ? formProblem(question.form, answer.content ?? {})
              : "Familiar can't show this form, so it can only be declined."
        if (problem) {
          throw new QuestionError(problem)
        }
      }
      if (question.kind === 'private') {
        if (!privateValues.has(id)) {
          throw new QuestionGone('That question is no longer waiting.')
        }
        if (answer.action === 'accept') {
          privateValues.set(id, answer.content ?? {})
        }
        question.answer = { action: answer.action }
      } else {
        question.answer = answer
      }
    }, context)

  /** Asks whether to run the call whose task is `id`, which then sleeps. */
  const askToRun = async (
    id: string,
    {
      conversation,
      ...draft
    }: Omit<Draft<Extract<Question, { kind: 'tool' }>>, 'kind'>,
  ) => {
    const question = await harness.commit(async (tx) => {
      const questions = await tx.doc(Questions)
      // Answered ones stay until their call ends, so a rerun can read them.
      for (const other of Object.values(questions)) {
        if (other.kind === 'tool' && (await callEnded(tx, other))) {
          delete questions[other.id]
        }
      }
      const question: Question = {
        ...draft,
        ...(await askedBy(tx, conversation)),
        kind: 'tool',
        id,
        at: (options.now ?? Date.now)(),
      }
      questions[id] = question
      return question
    }, context)
    void announce(question).catch(() => {})
  }

  /** Before a connection's tool or a destructive Familiar tool runs, asks or applies the owner's settings. */
  const extension = defineExtension({
    name: 'familiar.questions',
    hooks: [
      hook(ToolTask, {
        // Runs again each time the call wakes, and once it's asked, after
        // every restart and registry change too.
        beforeTool: async (call, api, context) => {
          const id = String(api.taskId)
          const asked = (await api.snapshot(Questions, context))?.[id]
          const reply = asked?.answer
          if (reply && reply.action !== 'accept') {
            return {
              block:
                reply.action === 'moved-on'
                  ? "The person sent a new message instead of answering, so this call didn't run."
                  : 'The person declined this call.',
            }
          }
          const registry = options.registry()
          const found = connectionToolOf(registry, call.name)
          // Familiar's own destructive tools always ask; the owner sets the
          // rest per connection.
          const destructive =
            !found &&
            registry
              .tools()
              .some(
                ({ tool }) =>
                  tool.name === call.name &&
                  (tool as FamiliarTool).annotations?.destructiveHint === true,
              )
          if (!asked && !found && !destructive) {
            return undefined
          }
          const { enabled, askBeforeRunning } = found
            ? toolSettingsOf(
                await api.snapshot(ToolSettingsDocument, context),
                found.connection,
                found.tool,
                found.annotations,
              )
            : { enabled: true, askBeforeRunning: true }
          // A plugin's tool, or one turned off while its question waited: an
          // MCP server's turned-off tools aren't registered at all.
          if (!enabled) {
            return {
              block: `The owner has turned ${call.name} off in Familiar.`,
            }
          }
          // Once it's asked, the answer decides, whatever the setting is by then.
          if (reply || (!asked && !askBeforeRunning)) {
            return undefined
          }
          if (!asked) {
            await askToRun(id, {
              conversation: api.conversationId,
              // A nested call shows under the call that made it.
              callId: call.parent?.callId ?? call.id,
              tool: call.name,
              arguments: call.arguments as JsonObject,
            })
          }
          return { sleep: { signals: [Answered.key(ANSWER)] } }
        },
        // A call that ended before its answer, such as a stopped one, takes
        // its question with it.
        afterTool: async (_call, _result, api, context) => {
          const id = String(api.taskId)
          const asked = (await api.snapshot(Questions, context))?.[id]
          if (asked && !asked.answer) {
            await harness.commit(async (tx) => {
              delete (await tx.doc(Questions))[id]
            }, context)
          }
          return undefined
        },
      }),
    ],
  })

  return {
    ask,
    answer,
    extension,
    /**
     * Clears what an earlier process left with nothing waiting for it: every
     * question but the approvals of calls still asleep. Reads tasks, so call
     * it before the commit writes any table.
     */
    clear: async (tx: Tx) => {
      const questions = await tx.doc(Questions)
      for (const question of Object.values(questions)) {
        if (question.kind !== 'tool' || (await callEnded(tx, question))) {
          delete questions[question.id]
        }
      }
    },
    /**
     * Wakes calls as their questions are answered, whoever answers, until the
     * Harness closes. Call it once `clear` has made the document.
     */
    start: async () => {
      const watch = (await harness.watchDoc(Questions, context))!
      watch.start(async () => {
        for (const { id, kind, answer } of Object.values(watch.value ?? {})) {
          if (kind === 'tool' && answer) {
            // Again for one already woken does nothing.
            await harness
              .signal(Number(id) as TaskId, Answered, ANSWER, null, context)
              .catch(() => {}) // closing: the next open reruns the gate
          }
        }
      })
    },
  }
}

export type QuestionsApi = ReturnType<typeof createQuestions>
