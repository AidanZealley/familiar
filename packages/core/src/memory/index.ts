import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness, Tx } from '@earendil-works/pi-durable'
import { Rooms } from '../rooms/rooms.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import { memoryApi } from './api.ts'
import { createMemoryExtension } from './extension.ts'
import { createFiling, type FilingOptions } from './filing/task.ts'
import { recallNote } from './recall.ts'
import { Memory } from './store.ts'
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

export type MemoryOptions = FilingOptions & {
  /** Familiar's clock. */
  now: () => number
}

/**
 * Memory's extensions, to install, and `open`, to call for each Familiar once
 * they are. Nothing runs before the Harness resumes, so it can open before
 * they're installed.
 */
/**
 * Automatic recall for one Familiar: the note of what its memory holds on
 * `query`, or null, read in the commit `tx` before any of its writes.
 */
export type Recall = (tx: Tx, query: string) => Promise<string | null>

export function createMemory(harness: Harness, options: MemoryOptions) {
  const context = BACKGROUND_CONTEXT
  // In this process for as long as the workspace runs, following its commits.
  const viewOf = memoryViews(harness, options.timeZone, context)
  const filing = createFiling(options)
  const extension = createMemoryExtension({
    viewOf,
    timeZone: options.timeZone,
  })

  return {
    extensions: [extension, filing.extension],
    /**
     * `familiar`'s automatic recall, once its memory has loaded. Call it
     * outside a commit; the recall it gives reads in one.
     */
    recallFor: async (familiar: FamiliarId): Promise<Recall> => {
      const view = viewOf(familiar)
      await view.ready()
      return async (tx, query) => {
        await view.catchUp(tx)
        return recallNote(
          view,
          query,
          options.now(),
          await tx.doc(Rooms),
          options.timeZone,
        )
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
