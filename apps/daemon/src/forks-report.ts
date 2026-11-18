import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import type { AssistantMessage, Message } from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'
import {
  CompactionEntry,
  createRegistry,
  Harness,
  type ConversationId,
  type EntryRecord,
  type Tx,
} from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import {
  Familiars,
  RUN_KIND,
  transcriptReader,
  type FamiliarId,
  type RunData,
} from '@familiar-ai/core/diagnostics'
import { createModels } from '@familiar-ai/core/models'
import { TRIAL_DIR, type TrialRun } from './demo/scenarios/forks.ts'

/**
 * The parallel-forks trial's report, over each run `forks-trial.ts` left in
 * the trial's directory: performance per turn, flag on against off, and the
 * structural warnings the plan lists. Prints it and writes `report.md` and
 * `answers.md` (every reply, for reading side by side) there.
 *
 *   node src/forks-report.ts
 */

const seconds = (ms: number | undefined) =>
  ms === undefined ? '–' : `${(ms / 1000).toFixed(1)}s`
const cents = (dollars: number) => `${(dollars * 100).toFixed(2)}¢`
const percent = (share: number) => `${Math.round(share * 100)}%`

const assistants = (messages: Message[]) =>
  messages.filter(
    (message): message is AssistantMessage => message.role === 'assistant',
  )

const tokensOf = (messages: readonly Message[]) =>
  messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)

async function scan(tx: Tx, conversationId: ConversationId) {
  const entries: EntryRecord[] = []
  let cursor
  do {
    const page = await tx.scanEntries(
      { conversationId, order: 'ascending' },
      500,
      cursor,
    )
    entries.push(...page.items)
    cursor = page.next
  } while (cursor)
  return entries
}

/** The mind's context after each write-back, and where it compacted. */
function mindShape(entries: EntryRecord[]) {
  const tokens = new Map<number, number>()
  let head: number | undefined
  let summary = 0
  const after: number[] = []
  let compactions = 0
  for (const entry of entries) {
    if (CompactionEntry.is(entry)) {
      head = entry.head
      summary = tokensOf(entry.model ?? [])
      compactions++
      after.push(-1) // marks the cut in the sawtooth
      continue
    }
    tokens.set(entry.id, tokensOf(entry.model ?? []))
    if (entry.kind === RUN_KIND) {
      let total = summary
      for (const [id, count] of tokens) {
        if (head === undefined || id >= head) {
          total += count
        }
      }
      after.push(total)
    }
  }
  return { after, compactions }
}

/** What one run's SQLite says, with its timings. */
async function measure(path: string) {
  const harness = await Harness.open(
    await openNodeSqliteStorage(path),
    { models: createModels(), registry: createRegistry() },
    context,
  )
  try {
    const usage = await harness.usage(context)
    const total = Object.values(usage.models).reduce(
      (sum, model) => sum + model.cost.total,
      0,
    )
    return await harness.commit(async (tx) => {
      const familiar = Number(
        Object.keys((await tx.doc(Familiars)).familiars)[0],
      ) as FamiliarId
      const mind = await scan(tx, familiar)
      const runs = mind.filter((entry) => entry.kind === RUN_KIND)
      const forks = runs.map((entry) => (entry.data as RunData).fork)
      let forkCompactions = 0
      for (const fork of forks) {
        forkCompactions += (await scan(tx, fork)).filter(
          (entry) => entry.conversationId === fork && CompactionEntry.is(entry),
        ).length
      }
      const exchanges: string[] = []
      await transcriptReader(familiar).read(tx, (exchange) =>
        exchanges.push(exchange.id),
      )
      const foreign = []
      for (const id of exchanges) {
        const entry = await tx.entry(Number(id.slice(1)) as never)
        if (entry?.conversationId !== familiar) {
          foreign.push(id)
        }
      }
      const causes = runs.map((entry) => (entry.data as RunData).cause)
      return {
        total,
        bytes: statSync(path).size,
        mind: mindShape(mind),
        runs,
        forkCompactions,
        duplicates: causes.length - new Set(causes).size,
        foreign,
      }
    }, context)
  } finally {
    await harness.close(context)
  }
}

/** The most turns in progress at one time. */
function mostAtOnce(run: TrialRun) {
  const points = run.steps.flatMap((step) => [
    { at: step.postedAt, change: 1 },
    { at: step.repliedAt ?? run.endedAt, change: -1 },
  ])
  points.sort((a, b) => a.at - b.at || a.change - b.change)
  let now = 0
  let most = 0
  for (const { change } of points) {
    now += change
    most = Math.max(most, now)
  }
  return most
}

const report: string[] = ['# Parallel forks trial: report', '']
const answers: string[] = ['# Parallel forks trial: answers', '']
const files = readdirSync(TRIAL_DIR)
  .filter((file) => /-(on|off)\.json$/.test(file))
  .sort()
const scenarios = [
  ...new Set(files.map((file) => file.replace(/-(on|off)\.json$/, ''))),
]

for (const scenario of scenarios) {
  report.push(`## ${scenario}`, '')
  for (const flag of ['off', 'on'] as const) {
    const base = join(TRIAL_DIR, `${scenario}-${flag}`)
    let run: TrialRun
    try {
      run = JSON.parse(readFileSync(`${base}.json`, 'utf8')) as TrialRun
    } catch {
      continue
    }
    if (flag === 'off') {
      answers.push(`## ${scenario}`, '', `Judge: ${run.question}`, '')
    }
    const measured = await measure(`${base}.sqlite`)
    report.push(`### Forks ${flag}`, '')
    answers.push(`### Forks ${flag}`, '')
    let turnCost = 0
    for (const [index, step] of run.steps.entries()) {
      const messages = (step.reply?.messages ?? []) as Message[]
      const said = assistants(messages)
      const first = said[0]
      const requestAt = first?.timestamp
      const cost = said.reduce(
        (sum, message) => sum + message.usage.cost.total,
        0,
      )
      turnCost += cost
      const prompt = first
        ? first.usage.input + first.usage.cacheRead + first.usage.cacheWrite
        : 0
      const cached = prompt ? first!.usage.cacheRead / prompt : 0
      const written = measured.runs.find(
        (entry) => (entry.data as RunData).cause === step.entry,
      )
      const ratio = written
        ? `${tokensOf(messages)} → ${tokensOf(written.model ?? [])} tokens`
        : '–'
      report.push(
        `${index + 1}. ${step.room}: "${step.text.slice(0, 60)}"`,
        `   - post → request ${seconds(requestAt && requestAt - step.postedAt)}, → first text ${seconds(step.firstAt && step.firstAt - step.postedAt)}, → reply ${seconds(step.repliedAt && step.repliedAt - step.postedAt)}`,
        `   - first request cache-read ${percent(cached)} of ${prompt} input tokens; turn cost ${cents(cost)}`,
        ...(flag === 'on' ? [`   - written back: ${ratio}`] : []),
      )
      const lines = messages.flatMap((message) =>
        message.role === 'assistant'
          ? message.content.flatMap((part) =>
              part.type === 'text'
                ? [part.text]
                : part.type === 'toolCall'
                  ? [`*(calls ${part.name} ${JSON.stringify(part.arguments)})*`]
                  : [],
            )
          : [],
      )
      answers.push(
        `**${step.room}** — ${step.text}`,
        '',
        `> ${(lines.join('\n\n') || `(${step.reply?.outcome ?? 'no reply'})`).replace(/\n/g, '\n> ')}`,
        '',
      )
    }
    report.push(
      '',
      `- Session: ${run.steps.length} messages, most at once ${mostAtOnce(run)}, turns ${cents(turnCost)}, everything (compaction too) ${cents(measured.total)}, database ${(measured.bytes / 1024).toFixed(0)} KiB (${(measured.bytes / 1024 / run.steps.length).toFixed(0)} KiB per message)`,
    )
    if (flag === 'on') {
      const shape = measured.mind.after
        .map((tokens) => (tokens < 0 ? '✂' : String(tokens)))
        .join(' ')
      report.push(
        `- Write-backs: ${measured.runs.length} for ${run.steps.length} turns, ${measured.duplicates} duplicated`,
        `- Mind context after each write-back (tokens, ✂ = compaction): ${shape || '–'}; ${measured.mind.compactions} mind compactions`,
        `- Compactions inside forks: ${measured.forkCompactions}${measured.forkCompactions ? ' ⚠️' : ''}`,
        `- Memory exchanges not from the mind: ${measured.foreign.length ? `${measured.foreign.join(', ')} ⚠️` : 'none'}`,
      )
    }
    report.push('')
  }
}

const dir = TRIAL_DIR
writeFileSync(join(dir, 'report.md'), report.join('\n'))
writeFileSync(join(dir, 'answers.md'), answers.join('\n'))
console.log(report.join('\n'))
console.log(`\nWrote ${join(dir, 'report.md')} and ${join(dir, 'answers.md')}.`)
