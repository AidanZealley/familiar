import { setTimeout } from 'node:timers/promises'
import { MemoryStorage } from '@earendil-works/pi-durable'
import type {
  Message,
  Provider,
  TranscriptContext,
} from '@earendil-works/pi-ai'
import {
  definePlugin,
  defineTool,
  type Author,
  type RoomApi,
  type RoomId,
  schema,
} from '@familiar-ai/core'
import {
  FilingRejected,
  nextNight,
  recallIn,
  replyTo,
  textOf,
  type Rejection,
} from '@familiar-ai/core/diagnostics'
import { createHome } from '../monitors-eval/home.ts'
import { openDaemonWorkspace } from '../workspace.ts'
import { createClock, EVAL_TIME_ZONE, noonOf } from './clock.ts'
import {
  createMeter,
  type EvalAccess,
  type Meter,
  type TokenTotals,
} from './model.ts'
import { grade, type Probe, type Scenario } from './scenarios.ts'
import { replyText, settle, within } from './settle.ts'
import { waitForClock } from './unfiled.ts'

const DAY = 24 * 60 * 60 * 1000
/** Small, as the unfiled eval's is, so what was said leaves the model's view and only memory can bring it back. */
const CONTEXT_BUDGET = 4_000
const REPLY_TIMEOUT = 5 * 60 * 1000
/** Day 0 of every scenario. */
const START = '2026-03-02'

/** What the model was shown for one probe, as text. */
export type Shown = {
  reply: string
  /** The memory section of the prompt. */
  section: string
  /** The recall note shown with the message, and what recall tool calls returned. */
  recalled: string
  /** The notes among it, one to a line. */
  notes: string
}

export type ProbeResult = {
  who: string
  room: string
  text: string
  /** Current notes on the user-visible memory pages before the question. */
  pageNotes?: string
  shown: Shown
  failures: string[]
}

/**
 * What filing did, in order: each `file` call the memory model made, as it
 * made it, and the notes of it filing then left out.
 */
export type FilingEvent =
  { at: string; file: unknown } | { at: string; rejected: readonly Rejection[] }

export type ScenarioResult = {
  id: string
  passed: boolean
  probes: ProbeResult[]
  /** So a failure shows whether the model never proposed a note or filing left it out. */
  filing: FilingEvent[]
  tokens: TokenTotals
  /** Monitors made automatically, by title, and when. */
  monitors?: { title: string; created: string }[]
  /** Tokens by usage kind: chat, memory, decision, proactive (set-up steps). */
  byKind?: Record<string, number>
}

/** Records every request the chat model is sent, whoever answers it. */
function tap(model: string) {
  const requests: TranscriptContext[] = []
  const wrap = (provider: Provider): Provider => ({
    ...provider,
    stream: (m, context, options) => {
      if (m.id === model) {
        requests.push(context)
      }
      return provider.stream(m, context, options)
    },
    streamSimple: (m, context, options) => {
      if (m.id === model) {
        requests.push(context)
      }
      return provider.streamSimple(m, context, options)
    },
  })
  return { requests, wrap }
}

/**
 * Records the arguments of each `file` call a model answers with: only
 * memory's filing has that tool.
 */
function filingTap(file: (args: unknown) => void) {
  const watch = (stream: ReturnType<Provider['stream']>) => {
    void stream
      .result()
      .then((message) => {
        for (const part of message.content) {
          if (part.type === 'toolCall' && part.name === 'file') {
            file(part.arguments)
          }
        }
      })
      .catch(() => {})
    return stream
  }
  return (provider: Provider): Provider => ({
    ...provider,
    stream: (m, context, options) =>
      watch(provider.stream(m, context, options)),
    streamSimple: (m, context, options) =>
      watch(provider.streamSimple(m, context, options)),
  })
}

/** The memory section of the prompt, as the latest system message that sets it gives it. */
const sectionOf = (messages: Message[]) =>
  messages.reduce(
    (section, message) =>
      message.role === 'system' && message.sections?.memory
        ? message.sections.memory
        : section,
    '',
  )

/** How recall starts a note's line. */
const NOTE = /^n\d+, /

/**
 * What memory put in front of the model: automatic recall's note on the
 * message, whole, and the notes among the `recall` tool's results. A search
 * the model chose also finds past conversations, which are the record, not
 * something memory kept, so only its notes count.
 */
const recalledIn = (requests: readonly TranscriptContext[]) => {
  const notes = new Set<string>()
  for (const { messages } of requests) {
    for (const message of messages) {
      const note = recallIn(message)
      if (note !== null) {
        notes.add(note)
      }
      if (message.role === 'toolResult' && message.toolName === 'recall') {
        for (const line of textOf(message).split('\n')) {
          if (NOTE.test(line)) {
            notes.add(line)
          }
        }
      }
    }
  }
  return [...notes].join('\n\n')
}

const authorOf = (name: string): Author => ({ id: name.toLowerCase(), name })

/**
 * Plays `scenario` in a real workspace on `access`'s models: each message in
 * its room at its day's noon, memory filing and writing profiles each night
 * in between, then
 * each probe asked at its day, graded on its reply, the memory section its
 * request carried and what recall showed.
 */
export async function runScenario(
  scenario: Scenario,
  access: EvalAccess,
  root: Meter,
  progress: (message: string) => void = () => {},
  /**
   * Gives the Familiar eval 2's mock home, so filing is told what it can
   * watch and may propose a monitor, as for a Familiar with connections.
   */
  watching = false,
): Promise<ScenarioResult> {
  const meter = createMeter(Infinity, { parent: root })
  const clock = createClock(noonOf(START))
  const storage = new MemoryStorage()
  const models = access.models(meter)
  const chat = tap(access.reply.model.modelId)
  const filing: FilingEvent[] = []
  const at = () => new Date(clock.now()).toISOString()
  const fileCalls = filingTap((file) => filing.push({ at: at(), file }))
  for (const provider of new Set([
    access.reply.model.provider,
    access.memory.model.provider,
  ])) {
    models.setProvider(fileCalls(chat.wrap(models.getProvider(provider)!)))
  }

  const plugin = definePlugin({
    name: 'scenario',
    title: 'Scenario',
    tools: [
      defineTool({
        name: 'read_page',
        description: 'Reads a web page and returns its text.',
        parameters: schema.obj({ url: schema.str() }),
        execute: async () => ({
          output: [{ type: 'text', text: scenario.page ?? 'Page not found.' }],
        }),
      }),
    ],
  })
  const sameModel = access.memory.model.modelId === access.reply.model.modelId
  const home = watching ? createHome() : undefined
  let monitors: ScenarioResult['monitors']
  const byKind: Record<string, number> = {}
  const { workspace, familiar } = await openDaemonWorkspace(
    {
      storage,
      models,
      chatModel: access.reply.model,
      modelChoices: sameModel ? [access.reply] : [access.reply, access.memory],
      memoryModel: access.memory.model,
      timeZone: EVAL_TIME_ZONE,
      contextBudget: CONTEXT_BUDGET,
      now: clock.now,
      setTimer: clock.setTimer,
      onReport: ({ error }) => {
        if (error instanceof FilingRejected) {
          filing.push({ at: at(), rejected: error.rejected })
        }
      },
      ...(home && { mcpStdio: home.transport }),
      plugins: scenario.page ? [plugin] : [],
      ...(scenario.page && { defaultCapabilities: { plugins: ['scenario'] } }),
    },
    'Familiar',
  )
  if (home) {
    await workspace.mcp.add({
      name: 'home',
      transport: { type: 'stdio', command: 'home', args: [] },
    })
    const deadline = Date.now() + 30_000
    while (
      !(await workspace.connections.list()).some(
        (connection) =>
          connection.kind === 'mcp' && connection.status.type === 'connected',
      )
    ) {
      if (Date.now() > deadline) {
        throw new Error('The mock home never connected.')
      }
      await setTimeout(10)
    }
    await workspace.familiars.get(familiar)!.setCapabilities({ mcp: ['home'] })
  }

  const rooms = new Map<string, RoomApi>()
  const roomFor = async (who: string, name?: string) => {
    const key = name ?? `dm:${who}`
    let room = rooms.get(key)
    if (!room) {
      const id: RoomId = name
        ? await workspace.rooms.create({
            name,
            familiars: [familiar],
          })
        : await workspace.rooms.dm(familiar, authorOf(who).id)
      room = (await workspace.rooms.get(id))!
      rooms.set(key, room)
    }
    return room
  }

  // DMs and rooms share a transcript. Its earlier recall notes describe
  // what used to be true, so check current facts on the pages people see.
  const currentNotes = async () => {
    const memory = workspace.familiars.get(familiar)!.memory
    const watch = await memory.watch()
    await watch.stop()
    const pages = await Promise.all(
      watch.value.subjects.map(({ id }) => memory.page(id)),
    )
    return pages
      .flatMap((page) => page.notes.map((note) => note.text))
      .join('\n')
  }

  const results: ProbeResult[] = []
  let sent = 0
  /** Posts a message and waits for the reply, running the clock through any retry. */
  const post = async (event: { who: string; room?: string; text: string }) => {
    const room = await roomFor(event.who, event.room)
    const entry = await room.post({
      author: authorOf(event.who),
      text: event.text,
      requestId: `${scenario.id}:${sent++}`,
    })
    await settle(
      workspace,
      clock,
      meter,
      // Short of memory's night, so a day's messages are filed then.
      nextNight(clock.now(), EVAL_TIME_ZONE),
    )
    return within(
      REPLY_TIMEOUT,
      `${scenario.id} got no reply in time.`,
      replyTo(room, entry),
      meter,
    )
  }

  try {
    await waitForClock(storage, clock, nextNight(clock.now(), EVAL_TIME_ZONE))
    const events = [
      ...scenario.say.map((event) => ({ event, probe: undefined })),
      ...scenario.probes.map((event) => ({
        event: event as Probe,
        probe: event as Probe,
      })),
    ].sort((a, b) => a.event.day - b.event.day)

    let day = -1
    for (const { event, probe } of events) {
      if (event.day !== day) {
        if (day >= 0) {
          // The night between: memory files what is left and writes profiles.
          const night = nextNight(clock.now(), EVAL_TIME_ZONE)
          clock.advanceTo(night)
          await settle(workspace, clock, meter, night + DAY / 2)
        }
        day = event.day
        clock.advanceTo(Math.max(clock.now(), noonOf(START) + day * DAY))
        // Advancing fires memory's overdue tick, such as a retry of a night
        // that failed; let it finish before the pages are read.
        await settle(
          workspace,
          clock,
          meter,
          nextNight(clock.now(), EVAL_TIME_ZONE),
        )
      }
      const pageNotes = probe?.notes ? await currentNotes() : undefined
      chat.requests.length = 0
      const answer = await post(event)
      meter.check()
      if (!probe) {
        continue
      }
      const first = chat.requests[0]
      const recalled = recalledIn(chat.requests)
      const shown: Shown = {
        reply: answer.outcome === 'answered' ? replyText(answer.messages) : '',
        section: first ? sectionOf(first.messages) : '',
        recalled,
        notes: recalled
          .split('\n')
          .filter((line) => NOTE.test(line))
          .join('\n'),
      }
      const failures = [
        ...grade('reply', probe.reply, shown.reply),
        ...grade('memory section', probe.section, shown.section),
        ...grade('recall', probe.recalled, shown.recalled),
        ...grade('memory pages', probe.notes, pageNotes ?? ''),
      ]
      results.push({
        who: probe.who,
        room: probe.room ?? 'DM',
        text: probe.text,
        ...(pageNotes !== undefined && { pageNotes }),
        shown,
        failures,
      })
      progress(
        `${scenario.id} (${probe.who}, ${probe.room ?? 'DM'}): ${failures.length ? `FAIL ${failures.join('; ')}` : 'pass'}`,
      )
    }
    if (home) {
      monitors = (await workspace.familiars.get(familiar)!.monitors.list()).map(
        ({ notice, created }) => ({
          title: notice.title,
          created: new Date(created).toISOString(),
        }),
      )
      for (const { kind, input, cacheRead, output } of (
        await workspace.usage.requests({ limit: 500 })
      ).requests) {
        byKind[kind] = (byKind[kind] ?? 0) + input + cacheRead + output
      }
    }
  } finally {
    await workspace.dismiss()
  }
  return {
    id: scenario.id,
    passed: results.every((result) => !result.failures.length),
    probes: results,
    filing,
    tokens: meter.totals(),
    ...(monitors && { monitors, byKind }),
  }
}
