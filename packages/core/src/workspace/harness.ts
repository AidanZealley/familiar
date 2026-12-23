import type { Models } from '@earendil-works/pi-ai'
import type {
  CompactionSettings,
  HarnessOptions,
  ModelRef,
  Registry,
} from '@earendil-works/pi-durable'
import { modelKey, type ModelChoice } from '../conversation/models.ts'
import type { WorkspaceOptions } from './index.ts'
import { FILING_EXTENSION } from '../memory/filing/task.ts'
import { WORK_EXTENSION } from '../jobs/index.ts'
import { SETUP_EXTENSION } from '../monitors/setup.ts'

export const DEFAULT_CONTEXT_BUDGET = 128_000

/**
 * Extensions for a Familiar's own calls, each selected only by its own
 * conversation: memory's filing (`file`, `tidy`), an automatic monitor's
 * set-up step (`read`, `watch`) and a background job's rules. No chat is
 * offered them.
 */
const PRIVATE_EXTENSIONS: ReadonlySet<string> = new Set([
  FILING_EXTENSION,
  SETUP_EXTENSION,
  WORK_EXTENSION,
])

export function chatExtensions(registry: Registry) {
  return registry
    .snapshot()
    .installed()
    .filter(({ name }) => !PRIVATE_EXTENSIONS.has(name))
}

/** How long a model response may go silent before it fails and is retried. */
const STREAM_TIMEOUT_MS = 180_000

/**
 * Compaction thresholds that keep requests under `budget`. Pi measures from
 * the top of the window, so the budget becomes the room reserved below it.
 * A window smaller than the budget keeps a quarter of itself free instead.
 */
function compactionFor(contextWindow: number, budget: number) {
  const limit = Math.min(budget, Math.floor(contextWindow * 0.75))
  return {
    // Above `contextWindow - reserveTokens`, the next request waits to compact.
    reserveTokens: contextWindow - limit,
    // What stays verbatim after compacting, leaving room to grow before the next.
    keepRecentTokens: Math.floor(limit / 3),
    // Starts compacting in the background at three quarters of the limit, so a
    // request rarely has to wait for it.
    backgroundTokens: Math.floor(limit / 4),
  }
}

/** A model's context window and the compaction thresholds `budget` gives it. */
export type ModelCompaction = {
  contextWindow: number
  compaction: Required<
    Pick<
      CompactionSettings,
      'reserveTokens' | 'keepRecentTokens' | 'backgroundTokens'
    >
  >
}

/**
 * Each model's compaction for `budget`, or undefined for a model `models`
 * doesn't know. Pi measures from the top of each model's own window, so
 * every model a conversation can switch to needs its own thresholds.
 */
export const compactionOf =
  (models: Pick<Models, 'getModel'>, budget: number) =>
  (model: ModelRef): ModelCompaction | undefined => {
    const contextWindow = models.getModel(
      model.provider,
      model.modelId,
    )?.contextWindow
    return contextWindow
      ? { contextWindow, compaction: compactionFor(contextWindow, budget) }
      : undefined
  }

/** Pi's options for this Familiar: its models, compaction, defaults and clock. */
export function harnessOptions(
  options: Pick<
    WorkspaceOptions,
    'models' | 'chatModel' | 'now' | 'setTimer' | 'onWake' | 'onReport'
  > & { modelChoices: readonly ModelChoice[] },
  registry: Registry,
  budget: number,
): HarnessOptions {
  // Looked up at each open, so a change of models applies on restart.
  const of = compactionOf(options.models, budget)
  const base = of(options.chatModel)?.compaction
  const modelOverrides = Object.fromEntries(
    options.modelChoices.flatMap(({ model }) => {
      const compaction = of(model)?.compaction
      return compaction ? [[modelKey(model), compaction]] : []
    }),
  )
  return {
    models: options.models,
    registry,
    settings: {
      // What a conversation gets unless it chooses: every installed
      // extension, read each time so MCP servers added later reach chat,
      // except those for a Familiar's own calls.
      get extensions() {
        return chatExtensions(registry)
      },
      compaction: base && { ...base, modelOverrides },
      // Without a limit, a stream that goes silent waits forever and blocks
      // its conversation. Over WebSockets this is the longest silence allowed;
      // over SSE, the longest wait for headers. Long enough for slow reasoning.
      stream: { timeoutMs: STREAM_TIMEOUT_MS },
      // Pi's default keeps inputs queued behind a failed run until the next
      // message, which would hold a due reminder back indefinitely.
      afterFailedRun: 'continue',
    },
    // Pi falls back to Date.now and setTimeout when these are undefined.
    now: options.now,
    setTimer: options.setTimer,
    // With it, Pi arms no timer for sleeping tasks and the host wakes it.
    onWake: options.onWake,
    onReport: options.onReport,
  }
}
