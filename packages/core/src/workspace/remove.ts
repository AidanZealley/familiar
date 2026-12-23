import type { Context } from '@earendil-works/chord/context'
import type {
  Harness,
  Tx,
  JsonObject,
  SessionDocFamilyToken,
} from '@earendil-works/pi-durable'
import { ThinkingLevels } from '../conversation/models.ts'
import { Jobs } from '../jobs/index.ts'
import { Filing } from '../memory/filing/task.ts'
import { Journal, keyOf, Memory, Pages } from '../memory/store.ts'
import type { FamiliarSecretsApi } from '../plugins/familiar-secrets.ts'
import { RoomCursors } from '../rooms/catch-up.ts'
import type { TurnInput } from '../rooms/log.ts'
import { leaveRooms } from '../rooms/rooms.ts'
import { TURN_TASK } from '../rooms/turn.ts'
import { Monitors } from '../monitors/monitors.ts'
import { Acted, Suggestions } from '../monitors/suggest.ts'
import { revokeFamiliar, Webhooks } from '../monitors/webhooks.ts'
import { Schedules } from '../schedules/schedules.ts'
import { familiarRecord, Familiars, type FamiliarId } from './familiars.ts'

/**
 * Every document family keyed by a Familiar (see `familiarDoc`): its
 * configuration and memory, which removing it retires. A new family joins
 * this list. Memory's pages and journal months are keyed by the Familiar
 * and their own, and listed in its memory index.
 */
const FAMILIAR_DOCS: SessionDocFamilyToken<JsonObject, null>[] = [
  Memory,
  Filing,
  Schedules,
  Monitors,
  Acted,
  Suggestions,
  ThinkingLevels,
  RoomCursors,
]

/**
 * Removes a Familiar, then stops its work. One commit takes it out of the
 * registry, every named room, the jobs and every webhook source's grants, retires
 * its documents and lists its saved
 * logins for `deleteRemovedSecrets`, so nothing new can start for it: rooms
 * route nothing to it, its DMs refuse new messages, and `familiarOf` finds
 * no owner for its conversations, which stay in storage with the rooms'
 * history. Then Pi's aborts stop what it was doing:
 * its turns in every room, its chat's run and queue, its schedules and
 * memory upkeep, background job and monitor suggestions (its chat's background tasks),
 * and the runs of upkeep and of its `watching` conversation. Throws for
 * a Familiar that doesn't exist.
 */
export async function removeFamiliar(
  harness: Harness,
  familiar: FamiliarId,
  context: Context,
  /** Runs the removing commit: monitors' `change`, as it changes what they watch. */
  commit: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>,
) {
  const { upkeep, watching } = await commit(async (tx) => {
    const { upkeep, watching } = await familiarRecord(tx, familiar)
    const registry = await tx.doc(Familiars)
    delete registry.familiars[familiar]
    registry.secretsToDelete = [...(registry.secretsToDelete ?? []), familiar]
    await leaveRooms(tx, familiar)
    delete (await tx.doc(Jobs))[familiar]
    revokeFamiliar(await tx.doc(Webhooks), familiar)
    const memory = await tx.doc(Memory, String(familiar), null)
    for (const subject of memory.subjects) {
      await tx.retireDoc(Pages, keyOf(familiar, subject.id))
    }
    for (const month of memory.months) {
      await tx.retireDoc(Journal, keyOf(familiar, month))
    }
    for (const family of FAMILIAR_DOCS) {
      await tx.retireDoc(family, String(familiar))
    }
    return { upkeep, watching }
  })

  // Turns first: one being delivered could otherwise queue an input in the
  // chat after its abort. Each files what it said before it was stopped.
  const { tasks } = await harness.inspect(context)
  const turns = tasks
    .map(({ record }) => record)
    .filter(
      (task) =>
        task.kind === TURN_TASK &&
        (task.input as TurnInput).familiar === familiar,
    )
  await Promise.all(turns.map((task) => harness.abortTask(task.id, context)))
  await Promise.all(turns.map((task) => harness.waitForTask(task.id, context)))

  for (const conversation of [familiar, upkeep, watching]) {
    await (
      await harness.conversation(conversation, context)
    )?.abort(context, {
      background: true,
    })
  }
}

/**
 * Deletes the saved logins of every removed Familiar still listed, each
 * then taken off the list. Deleting is idempotent, so one interrupted by a
 * crash or a failed store is simply done again: by the next removal, or the
 * next open.
 */
export async function deleteRemovedSecrets(
  harness: Harness,
  secrets: FamiliarSecretsApi | undefined,
  context: Context,
) {
  const registry = await harness.snapshot(Familiars, context)
  for (const familiar of registry?.secretsToDelete ?? []) {
    await secrets?.remove(familiar)
    await harness.commit(async (tx) => {
      const registry = await tx.doc(Familiars)
      const left = registry.secretsToDelete?.filter((id) => id !== familiar)
      if (left?.length) {
        registry.secretsToDelete = left
      } else {
        delete registry.secretsToDelete
      }
    }, context)
  }
}
