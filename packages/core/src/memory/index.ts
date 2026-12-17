import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import { Rooms } from '../rooms/rooms.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { memoryApi } from './api.ts'
import { createMemoryExtension } from './extension.ts'
import { createFiling, type FilingOptions } from './filing/task.ts'
import type { Decide } from '../workspace/decisions.ts'
import { noteOf, recallHits } from './recall.ts'
import { Memory } from './store.ts'
import { keptExchanges } from './trim.ts'
import { memoryViews } from './view.ts'

export { MemoryError, type MemoryApi } from './api.ts'
export type {
  JournalLine,
  JournalState,
  MemoryState,
  Note,
  PageState,
  Subject,
} from './store.ts'

export type MemoryOptions = Omit<FilingOptions, 'viewOf'> & {
  /** Familiar's clock. */
  now: () => number
  /** Leaves out what automatic recall finds that won't help (see trim.ts). */
  decide: Decide
}

/**
 * Memory's extensions, to install, and `open`, to call for each Familiar once
 * they are. Nothing runs before the Harness resumes, so it can open before
 * they're installed.
 */
/**
 * Automatic recall for one Familiar: the note of what its memory holds on
 * `query`, or null. Call it outside a commit: it reads in its own, then
 * may wait on the decision model.
 */
export type Recall = (query: string, context: Context) => Promise<string | null>

export function createMemory(harness: Harness, options: MemoryOptions) {
  const context = BACKGROUND_CONTEXT
  // In this process for as long as the workspace runs, following its commits.
  const viewOf = memoryViews(harness, options.timeZone, context)
  const filing = createFiling({ ...options, viewOf })
  const extension = createMemoryExtension({
    viewOf,
    timeZone: options.timeZone,
  })

  return {
    extensions: [extension, ...filing.extensions],
    /** `familiar`'s automatic recall, once its memory has loaded. */
    recallFor: async (familiar: FamiliarId): Promise<Recall> => {
      const view = viewOf(familiar)
      await view.ready()
      return async (query, context) => {
        const now = options.now()
        const found = await harness.commit(async (tx) => {
          await view.catchUp(tx)
          return recallHits(view, query, now, options.timeZone)
        }, context)
        const [keep, rooms] = await Promise.all([
          keptExchanges(options.decide, familiar, found, now, options.timeZone),
          harness.snapshot(Rooms, context),
        ])
        return noteOf(found, rooms ?? { rooms: {} }, options.timeZone, keep)
      }
    },
    /** Starts `familiar`'s filing and returns its memory. */
    open: async (familiar: FamiliarId) => {
      await harness.commit(async (tx) => {
        await filing.start(tx, familiar)
        // Watches only attach to documents that exist.
        await tx.doc(Memory, String(familiar), null)
      }, context)
      return memoryApi(harness, familiar, viewOf(familiar), options.now)
    },
  }
}
