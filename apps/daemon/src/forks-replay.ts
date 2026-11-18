import { copyFileSync, existsSync } from 'node:fs'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import type { Message } from '@earendil-works/pi-ai'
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
  contextTokens,
  Familiars,
  RUN_KIND,
  writeBack,
  type FamiliarId,
} from '@familiar-ai/core/diagnostics'
import { createModels } from '@familiar-ai/core/models'

/**
 * The trial's offline replay, without a model call: copies a workspace
 * (never the live one), pushes each Familiar chat's runs through the
 * condense-and-write-back step into a fresh mind in the copy, and compares
 * context size and compactions with the original chat. Mind compaction is
 * simulated with the workspace defaults: compact above `MIND_LIMIT`, keep
 * the newest `KEEP` tokens, and a summary the size of the chat's own.
 *
 *   node src/forks-replay.ts <workspace.sqlite> <copy.sqlite>
 */

const BUDGET = 64_000
const MIND_LIMIT = BUDGET / 2
const KEEP = Math.floor(BUDGET / 3)
/** Where a fork would start compacting its own copy: three quarters of the budget. */
const FORK_COMPACTS = Math.floor((BUDGET * 3) / 4)

const [source, copy] = process.argv.slice(2)
if (!source || !copy || source.endsWith('/familiar/familiar.sqlite')) {
  throw new Error(
    'Usage: forks-replay.ts <workspace.sqlite> <copy.sqlite>, never the live workspace.',
  )
}
if (!existsSync(copy)) {
  copyFileSync(source, copy)
}

const tokensOf = (messages: readonly Message[]) =>
  messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)

const isInput = (entry: EntryRecord) =>
  !entry.head && !!entry.model?.some((message) => message.role === 'user')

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

const harness = await Harness.open(
  await openNodeSqliteStorage(copy),
  { models: createModels(), registry: createRegistry() },
  context,
)
try {
  const familiars = await harness.commit(
    async (tx) => Object.keys((await tx.doc(Familiars)).familiars),
    context,
  )
  for (const id of familiars) {
    const chat = Number(id) as FamiliarId
    const base = await harness.commit(async (tx) => {
      const entries = await scan(tx, chat)
      const compactions = entries.filter((entry) => CompactionEntry.is(entry))
      const summary = compactions.length
        ? Math.round(
            compactions.reduce(
              (sum, entry) => sum + tokensOf(entry.model ?? []),
              0,
            ) / compactions.length,
          )
        : 2_000
      // Each input with its run: the entries after it, up to the next input.
      const runs: { input: EntryRecord; messages: Message[] }[] = []
      for (const entry of entries) {
        if (isInput(entry)) {
          runs.push({ input: entry, messages: [] })
        } else if (
          runs.length &&
          (entry.kind === 'pi.assistant' || entry.kind === 'pi.tool-result')
        ) {
          runs.at(-1)!.messages.push(...(entry.model ?? []))
        }
      }
      // The original's context at each input, as its model saw it.
      const original: number[] = []
      let head: number | undefined
      let summaryTokens = 0
      const sizes = new Map<number, number>()
      for (const entry of entries) {
        if (CompactionEntry.is(entry)) {
          head = entry.head
          summaryTokens = tokensOf(entry.model ?? [])
          continue
        }
        sizes.set(entry.id, tokensOf(entry.model ?? []))
        if (isInput(entry)) {
          let total = summaryTokens
          for (const [entryId, size] of sizes) {
            if (head === undefined || entryId >= head) {
              total += size
            }
          }
          original.push(total)
        }
      }

      const mind = (
        await tx.createConversation({ ownership: { kind: 'ownerless' } })
      ).id as FamiliarId
      let raw = 0
      for (const [index, { input, messages }] of runs.entries()) {
        raw += tokensOf([...(input.model ?? []), ...messages])
        await writeBack(tx, mind, input, messages, {
          fork: chat,
          room: chat,
          cause: input.id,
          outcome: 'answered',
          at: input.model?.[0]?.timestamp ?? index,
        })
      }
      return {
        mind,
        runs: runs.length,
        raw,
        compactions: compactions.length,
        original,
        summary,
      }
    }, context)
    const result = await harness.commit(async (tx) => {
      const { mind, raw, summary, original } = base
      const mindEntries = await scan(tx, mind)
      const written = mindEntries.reduce(
        (sum, entry) => sum + tokensOf(entry.model ?? []),
        0,
      )
      // The mind compacted as the turn would, simulated: no model calls.
      let kept: number[] = []
      let mindSummary = 0
      let mindCompactions = 0
      const mindAfter: number[] = []
      for (let at = 0; at < mindEntries.length; at++) {
        kept.push(tokensOf(mindEntries[at]!.model ?? []))
        if (mindEntries[at]!.kind !== RUN_KIND) {
          continue
        }
        let size = mindSummary + kept.reduce((a, b) => a + b, 0)
        mindAfter.push(size)
        if (size > MIND_LIMIT) {
          mindCompactions++
          const newest: number[] = []
          let total = 0
          for (const tokens of [...kept].reverse()) {
            if (total + tokens > KEEP) {
              break
            }
            newest.unshift(tokens)
            total += tokens
          }
          kept = newest
          mindSummary = summary
          size = mindSummary + total
        }
      }
      const lines = mindEntries
        .filter((entry) => entry.kind === RUN_KIND)
        .flatMap((entry) =>
          (entry.model ?? []).flatMap((message) =>
            message.role === 'assistant'
              ? message.content.flatMap((part) =>
                  part.type === 'text' ? part.text.split('\n') : [],
                )
              : [],
          ),
        )
        .filter((line) => line.startsWith('↳ '))
      const cut = lines.filter((line) => line.endsWith('…')).length
      const real = await contextTokens(tx, mind)
      return {
        runs: base.runs,
        raw,
        written,
        originalCompactions: base.compactions,
        originalMax: Math.max(0, ...original),
        originalLast: original.at(-1) ?? 0,
        overForks: original.filter((size) => size > FORK_COMPACTS).length,
        mindCompactions,
        mindMax: Math.max(0, ...mindAfter),
        mindLast: mindAfter.at(-1) ?? 0,
        real,
        summary,
        tools: lines.length,
        cut,
      }
    }, context)
    console.log(
      [
        `Familiar ${chat}: ${result.runs} exchanges`,
        `- Raw runs ${result.raw} tokens → written back ${result.written} tokens (${(result.raw / Math.max(1, result.written)).toFixed(1)}×)`,
        `- Original chat: ${result.originalCompactions} compactions, context peak ${result.originalMax}, last ${result.originalLast}`,
        `- Mind (limit ${MIND_LIMIT}, keep ${KEEP}, summary ~${result.summary}): ${result.mindCompactions} compactions, context peak ${result.mindMax}, last ${result.mindLast}`,
        `- Uncompacted mind in the copy: ${result.real} tokens`,
        `- Tool calls written back: ${result.tools}, results cut short: ${result.cut}`,
      ].join('\n'),
    )
  }
} finally {
  await harness.close(context)
}
