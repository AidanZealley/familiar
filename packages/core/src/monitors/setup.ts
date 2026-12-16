import { CODEMODE_TOOL_NAME } from '@earendil-works/pi-durable/codemode'
import {
  defineTask,
  hook,
  ToolTask,
  type Harness,
  type Tx,
} from '@earendil-works/pi-durable'
import { SETUP_KIND, type SetupData } from '../conversation/message.ts'
import type { FilingWatch, WatchCandidate } from '../memory/filing/watch.ts'
import { normalized } from '../memory/store.ts'
import { STAY_QUIET } from '../rooms/tools.ts'
import { membersOf, Rooms } from '../rooms/rooms.ts'
import type { ToolRunsApi } from '../tool-runs/index.ts'
import { callInput } from '../tools.ts'
import {
  familiarDoc,
  familiarFor,
  type FamiliarId,
} from '../workspace/familiars.ts'
import { Monitors } from './monitors.ts'
import { granted, Sources } from './sources.ts'

/**
 * Automatic monitors: memory filing proposes at most one thing per call
 * that a person clearly cares about the state of (a candidate), and a
 * set-up turn, a quiet input in the Familiar's chat, looks for a signal to
 * watch it by and writes the monitor with `monitors__watch`, which
 * announces it. Code gates the turn before it runs (a candidate, a title
 * nothing watched or stopped already has, the proactive cap), and
 * `addMonitor` gates the write by signal. The turn may only read: every
 * tool call whose input is a set-up turn passes `setupGate`.
 */

/** The task's name, by which evals and hosts find set-up turns under way. */
export const SETUP_TASK = 'familiar.monitors.setup'

/** How much of what a Familiar watches and stopped filing sees, in characters. */
const LISTED = 300

/** Tools a set-up turn may call beyond the Familiar's read-only connection tools. */
const SETUP_TOOLS = new Set([
  CODEMODE_TOOL_NAME,
  'monitors__watch',
  'monitors__context',
  'monitors__list',
  STAY_QUIET,
])

type SetupInput = SetupData & { familiar: FamiliarId; id: string }

const finished = {
  status: 'terminal',
  outcome: { status: 'completed', result: null },
} as const

/** A set-up turn's input, as the Familiar reads it. */
export const setupPrompt = ({ creator, about, quote }: SetupData) =>
  `[Monitor set-up: nobody sees this turn] From your memory of ${creator.name}: they care about ${about} ("${quote}"). If a value you can read tells you this (a read-only tool of your connections, or a webhook source in monitors__list), watch it with tools.monitors__watch for them: check what it returns first, read the one thing by its ID, and choose proactivity as they'd want it. Its announce line is all they'll see. Only read-only tools run here. If nothing you can read tells this, or you already watch it, change nothing and answer only "Nothing to watch."`

/** Whether `title` names the same thing as `about`, give or take wording. */
const sameThing = (title: string, about: string) => {
  const a = normalized(title)
  const b = normalized(about)
  return !!a && !!b && (a.includes(b) || b.includes(a))
}

/** Clips a list of titles to what's left of `budget`. */
const titles = (all: readonly string[], budget: { left: number }) => {
  const kept: string[] = []
  for (const title of all) {
    if (title.length + 2 > budget.left) {
      break
    }
    budget.left -= title.length + 2
    kept.push(title)
  }
  return kept.join('; ')
}

export function createSetup(
  harness: Harness,
  options: {
    tools: Pick<ToolRunsApi, 'list'>
    /** The MCP connections `familiar` uses, as of `tx`. */
    connections: (tx: Tx, familiar: FamiliarId) => Promise<string[]>
    /** Admits one set-up turn under the proactive cap; false over it. */
    admit: (familiar: FamiliarId) => Promise<boolean>
  },
) {
  const SetupTask = defineTask<SetupInput, { phase: 'admit' | 'run' }, null>({
    name: SETUP_TASK,
    version: 1,
    initial: () => ({ phase: 'admit' }),
    phases: {
      // A rerun after a crash here counts it twice: the cap errs low.
      admit: async (task, runtime, context) => {
        const admitted = await options.admit(task.input.familiar)
        return runtime.commit(
          () =>
            admitted
              ? { status: 'running', checkpoint: { phase: 'run' } }
              : finished,
          context,
        )
      },
      // Queued like any input while the chat is busy; a rerun finds the
      // same submission by its request ID.
      run: async (task, runtime, context) => {
        const { familiar, id, ...data } = task.input
        const chat = await runtime.conversation(familiar, context)
        if (chat) {
          const submission = await chat.submit(
            {
              type: 'input',
              content: setupPrompt(data),
              requestId: `setup:${id}`,
              entry: { kind: SETUP_KIND, data },
            },
            context,
          )
          await submission.wait(context)
        }
        return runtime.commit(() => finished, context)
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      ),
  })

  /** What filing is told and does with its candidate. */
  const watch: FilingWatch = {
    summary: async (tx, familiar) => {
      const connections = await options.connections(tx, familiar)
      const sources = await tx.doc(Sources)
      const readable = Object.values(sources.sources)
        .filter(({ id }) => granted(sources, id, familiar))
        .map(({ name }) => name)
      if (!connections.length && !readable.length) {
        return undefined
      }
      const own = await familiarDoc(tx, Monitors, familiar)
      const budget = { left: LISTED }
      const watched = titles(
        Object.values(own.monitors)
          .sort((a, b) => b.created - a.created)
          .map(({ notice }) => notice.title),
        budget,
      )
      const stopped = titles(
        [...own.removed].reverse().map(({ title }) => title),
        budget,
      )
      return [
        `Can read: ${[
          ...(connections.length
            ? [`connections ${connections.join(', ')}`]
            : []),
          ...(readable.length ? [`webhooks ${readable.join(', ')}`] : []),
        ].join('; ')}.`,
        `Watches: ${watched || '(nothing)'}.`,
        ...(stopped ? [`Stopped, never to suggest again: ${stopped}.`] : []),
      ].join('\n')
    },

    candidate: async (tx, familiar, candidate: WatchCandidate) => {
      const { room, author, about, quote } = candidate
      const record = (await tx.doc(Rooms)).rooms[room]
      if (!record || !membersOf(record).includes(familiar)) {
        return
      }
      // Saves a turn on what's plainly watched or stopped already; the
      // write is checked by signal (`addMonitor`).
      const own = await familiarDoc(tx, Monitors, familiar)
      if (
        Object.values(own.monitors).some(({ notice }) =>
          sameThing(notice.title, about),
        ) ||
        own.removed.some(({ title }) => sameThing(title, about))
      ) {
        return
      }
      const id = crypto.randomUUID()
      await tx.createTask(
        SetupTask,
        { familiar, id, room, creator: author, about, quote },
        {
          ownership: { kind: 'conversation' },
          conversationId: familiar,
          background: true,
        },
      )
    },
  }

  /**
   * Nobody watches a set-up turn, so it may only read: its calls run only
   * if they're the monitor tools, code mode, or one of its Familiar's
   * connection tools marked read-only and not set to ask first. Decided
   * by the call's input, never by what the model was told.
   */
  const setupGate = hook(ToolTask, {
    beforeTool: async (call, api, context) => {
      const familiar = await harness.commit(async (tx) => {
        const input = await callInput(tx, api.taskId)
        return input?.kind === SETUP_KIND
          ? familiarFor(tx, api.conversationId)
          : undefined
      }, context)
      if (familiar === undefined || SETUP_TOOLS.has(call.name)) {
        return undefined
      }
      const tool = (await options.tools.list(familiar)).find(
        ({ name }) => name === call.name,
      )
      return tool?.annotations?.readOnlyHint === true && !tool.askBeforeRunning
        ? undefined
        : {
            block: `${call.name} can't run while setting up a monitor: only read-only tools and monitors__watch can.`,
          }
    },
  })

  return { task: SetupTask, watch, gate: setupGate }
}
