import type { PlatformService } from './service/index.ts'

/**
 * Stops the service, makes `change`, and starts it again: how an update and a
 * restore replace what it runs or runs on. This owns the service from the
 * stop until Familiar is known to run, so nothing in between leaves it
 * stopped without trying to go back:
 *
 * - Stopping or `change` fails: things are as they were, so the service starts
 *   again.
 * - Starting fails, or `answers` rejects: `undo` puts back what was there and
 *   the service starts with that. The failure is returned, with whether what
 *   was put back answers. Without `undo`, it's thrown.
 */
export async function changeover({
  service,
  change,
  start = () => service.start(),
  answers,
  undo,
  answersAfterUndo = answers,
}: {
  service: Pick<PlatformService, 'stop' | 'start' | 'install'>
  change(): void | Promise<void>
  start?(): void
  answers(): Promise<void>
  /** Undefined when there's nothing to go back to, once `change` is made. */
  undo(): (() => Promise<void>) | undefined
  answersAfterUndo?(): Promise<void>
}): Promise<{ failure: unknown; recovered: boolean } | undefined> {
  /** Registering it starts it too, for when that's what went wrong. */
  const startAgain = () => {
    try {
      service.start()
    } catch {
      service.install()
    }
  }

  try {
    service.stop()
    await change()
  } catch (error) {
    // Stopping too: it can fail having already stopped it from starting.
    try {
      startAgain()
    } catch (second) {
      throw new Error(
        `${messageOf(error)} Familiar couldn't be started again either: ${messageOf(second)}`,
        { cause: second },
      )
    }
    throw error
  }
  try {
    start()
    await answers()
    return undefined
  } catch (failure) {
    const goBack = undo()
    if (!goBack) {
      throw failure
    }
    try {
      service.stop()
    } catch {
      // It may never have started. `goBack` refuses if it's still running.
    }
    try {
      await goBack()
    } finally {
      startAgain()
    }
    try {
      await answersAfterUndo()
      return { failure, recovered: true }
    } catch {
      return { failure, recovered: false }
    }
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
