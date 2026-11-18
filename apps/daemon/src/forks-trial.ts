import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Provider } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import type { EntryId } from '@earendil-works/pi-durable'
import type { RoomApi, RoomId } from '@familiar-ai/core'
import { replyTo } from '@familiar-ai/core/diagnostics'
import { createModels } from '@familiar-ai/core/models'
import {
  forkScenarios,
  forksPlugin,
  TRIAL_DIR,
  type ForkScenario,
  type StepTiming,
  type TrialRun,
} from './demo/scenarios/forks.ts'
import { openDaemonWorkspace } from './workspace.ts'

/**
 * Plays the parallel-forks trial's scenarios against a real model (Sonnet
 * 5.5 at low effort, through the eval's own Anthropic key), each in a fresh
 * SQLite workspace of its own under the trial's directory, never the
 * installation's. Writes, per run, `<scenario>-<on|off>.sqlite` and a
 * `.json` of when each message was posted, first answered and replied to,
 * which `forks-report.ts` reads.
 *
 *   node src/forks-trial.ts [on|off|both] [scenario id …]
 */

const KEY_FILE = join(homedir(), '.local/share/familiar-eval/anthropic-api-key')
const MODEL = { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }
const PERSON = { id: 'rowan', name: 'Rowan' }
const REPLY_TIMEOUT = 5 * 60 * 1000

/** Anthropic with the eval's key and nothing else, so no ambient credential is used. */
function keyedModels() {
  const apiKey = readFileSync(KEY_FILE, 'utf8').trim()
  const provider: Provider = {
    ...anthropicProvider(),
    auth: {
      apiKey: {
        name: 'Eval-only Anthropic API key',
        resolve: async () => ({ auth: { apiKey }, source: 'eval key' }),
      },
    },
  }
  const models = createModels()
  models.setProvider(provider)
  return models
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const timeout = <T>(work: Promise<T>, what: string) =>
  Promise.race([
    work,
    sleep(REPLY_TIMEOUT).then(() => {
      throw new Error(`${what} got no reply in time.`)
    }),
  ])

/** Records when `entry`'s turn first streams text. */
async function watchFirst(room: RoomApi, entry: EntryId, step: StepTiming) {
  const watch = await room.watchTurns()
  watch.start(async (call) => {
    if (call.kind !== 'value' || step.firstAt !== undefined) {
      return
    }
    const turn = Object.values(call.value).find(
      (turn) => turn.cause === entry && turn.status === 'running',
    )
    // The first partial with something in it: text, thinking or a tool call.
    if (
      turn &&
      'generation' in turn &&
      (turn.generation?.message?.content?.length ?? 0) > 0
    ) {
      step.firstAt = Date.now()
    }
  })
  return watch
}

async function playScenario(scenario: ForkScenario, forks: boolean) {
  mkdirSync(TRIAL_DIR, { recursive: true })
  const base = join(TRIAL_DIR, `${scenario.id}-${forks ? 'on' : 'off'}`)
  rmSync(`${base}.sqlite`, { force: true })
  const { workspace, familiar } = await openDaemonWorkspace(
    {
      storage: await openNodeSqliteStorage(`${base}.sqlite`),
      models: keyedModels(),
      chatModel: MODEL,
      modelChoices: [{ model: MODEL, thinkingLevel: 'low' }],
      memoryModel: MODEL,
      timeZone: 'Europe/London',
      forks,
      plugins: [forksPlugin],
      defaultCapabilities: { plugins: [forksPlugin.name] },
      people: [PERSON],
      // Unique to the run, so no run reads the prompt cache another warmed.
      hostInstructions: `Trial run ${scenario.id}, forks ${forks ? 'on' : 'off'}, started ${new Date().toISOString()}.`,
    },
    'Wren',
  )
  const rooms = new Map<string, RoomApi>()
  const roomFor = async (name: string) => {
    let room = rooms.get(name)
    if (!room) {
      const id: RoomId =
        name === 'dm'
          ? await workspace.rooms.dm(familiar, PERSON.id)
          : await workspace.rooms.create({
              name,
              familiars: [familiar],
              lead: familiar,
            })
      room = (await workspace.rooms.get(id))!
      rooms.set(name, room)
    }
    return room
  }
  const run: TrialRun = {
    scenario: scenario.id,
    question: scenario.question,
    forks,
    startedAt: Date.now(),
    endedAt: 0,
    steps: [],
  }
  const pending: Promise<void>[] = []
  const watches: { stop(): Promise<unknown> }[] = []
  try {
    for (const [index, step] of scenario.steps.entries()) {
      const room = await roomFor(step.room)
      const postedAt = Date.now()
      const entry = await room.post({
        author: PERSON,
        text: step.text,
        requestId: `${scenario.id}:${index}`,
      })
      const timing: StepTiming = {
        room: step.room,
        text: step.text,
        entry,
        postedAt,
      }
      run.steps.push(timing)
      watches.push(await watchFirst(room, entry, timing))
      const replied = timeout(replyTo(room, entry), step.text).then((reply) => {
        timing.repliedAt = Date.now()
        timing.reply = reply
        console.log(
          `[${scenario.id} ${forks ? 'on' : 'off'}] ${step.room}: ${step.text}\n  → ${((timing.repliedAt - postedAt) / 1000).toFixed(1)}s`,
        )
      })
      pending.push(replied)
      if (step.then === undefined || step.then === 'reply') {
        await replied
      } else {
        await sleep(step.then * 1000)
      }
    }
    await Promise.all(pending)
    // Write-backs and any mind compaction finish just after the last reply.
    await sleep(5000)
  } finally {
    run.endedAt = Date.now()
    await Promise.all(watches.map((watch) => watch.stop()))
    await workspace.dismiss()
    writeFileSync(`${base}.json`, JSON.stringify(run, null, 2))
  }
  return run
}

{
  if (!existsSync(KEY_FILE)) {
    throw new Error(`No eval Anthropic key at ${KEY_FILE}.`)
  }
  const [mode = 'both', ...ids] = process.argv.slice(2)
  const flags = mode === 'both' ? [false, true] : [mode === 'on']
  const chosen = ids.length
    ? forkScenarios.filter((scenario) => ids.includes(scenario.id))
    : forkScenarios
  for (const scenario of chosen) {
    for (const forks of flags) {
      await playScenario(scenario, forks)
    }
  }
}
