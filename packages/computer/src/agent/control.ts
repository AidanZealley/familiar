import type { ComputerCall, ComputerControl } from '../host.ts'

/**
 * What a Familiar's call does: whether it only looks,
 * whether it uses the display, so runs alone there, and whether it's
 * `private`, so even a look waits while a person has control, as every
 * browser tool does: they may be typing a password.
 */
export type CallKind = { reads: boolean; display: boolean; private: boolean }

/** A call's outcome: it ran, or not, and what to tell the Familiar first. */
export type Outcome<T> =
  { ran: true; value: T; note?: string } | { ran: false; note: string }

/** Settles when `signal` aborts. */
export const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.aborted
      ? resolve()
      : signal.addEventListener('abort', () => resolve(), { once: true }),
  )

/**
 * Who has the agent's part, the one place it changes, and the one place that
 * admits the Familiar's calls, deciding as each is about to run, not as it's
 * asked for. Calls on the display run one at a time, in the order they came.
 *
 * A person's hold lasts exactly as long as its signal. From the moment they
 * ask, no action or private look starts, and they get control once the call
 * on the display already running has finished. An action asked for before
 * they handed back never runs, since what it meant to act on may have gone;
 * a private look runs then. Other looks run meanwhile, with a note.
 * The first call after the hand back carries a note, so a take-over between
 * calls is reported too.
 */
export function agentControl(thing: 'computer' | 'browser') {
  const using = `A person has taken over your ${thing} and is using it now, so the screen may change under you.`
  const used = `A person used your ${thing} since your last call, so the screen may have changed.`
  const waited = `A person took over your ${thing} while this waited, so it didn't run. Look at the screen again before acting.`

  let state: ComputerControl = 'familiar'
  /** How many times a person has handed back. */
  let handBacks = 0
  /** Settles when the person hands back. */
  let handedBack = Promise.resolve()
  /** The Familiar's calls waiting for the hand back. */
  const waiting = new Set<ComputerCall>()
  /** Settles when the call on the display, if any, has finished. */
  let running: Promise<void> | undefined

  return {
    /**
     * Gives a person control until `signal` aborts, calling `onHeld`
     * once they have it, or answers why not: someone else has it. If they
     * had it, it's theirs until `onHandBack` has finished.
     */
    hold: async (
      signal: AbortSignal,
      onHeld: () => void,
      onHandBack?: () => Promise<void>,
    ): Promise<string | undefined> => {
      if (state === 'person') {
        return `Someone else is using this ${thing}.`
      }
      if (signal.aborted) {
        return undefined
      }
      state = 'person'
      let handBack!: () => void
      handedBack = new Promise((resolve) => (handBack = resolve))
      try {
        await Promise.race([running, aborted(signal)])
        if (!signal.aborted) {
          onHeld()
          await aborted(signal)
          await onHandBack?.()
        }
      } finally {
        state = 'returned'
        handBacks++
        handBack()
      }
      return undefined
    },
    /**
     * Runs the Familiar's `call` with `act` once it may, or answers why it
     * never will. `onWait` is called if it waits for a person to hand back.
     * Throws, having run nothing, if `signal` aborts first; after that the
     * display stays busy until `act` has really ended.
     */
    run: async <T>(
      call: ComputerCall,
      kind: CallKind,
      signal: AbortSignal,
      onWait: () => void,
      act: () => Promise<T>,
    ): Promise<Outcome<T>> => {
      const asked = handBacks
      const waits = kind.private || !kind.reads
      try {
        for (;;) {
          signal.throwIfAborted()
          if (state === 'person' && waits) {
            if (!waiting.has(call)) {
              waiting.add(call)
              onWait()
            }
            await Promise.race([handedBack, aborted(signal)])
          } else if (state !== 'person' && kind.display && running) {
            await Promise.race([running, aborted(signal)])
          } else {
            break
          }
        }
      } finally {
        waiting.delete(call)
      }
      // Admitted: nothing below waits before `act` starts, so a take-over
      // either came first and stopped it, or waits for it.
      let note = state === 'person' ? using : undefined
      const returned = state === 'returned'
      if (returned) {
        state = 'familiar'
        note = used
      }
      if (!kind.reads && (returned || handBacks !== asked)) {
        return {
          ran: false,
          note:
            handBacks === asked
              ? `${used} This didn't run: look again before acting.`
              : waited,
        }
      }
      const result = act()
      // A look while a person has the display changes nothing on it.
      if (kind.display && state !== 'person') {
        const done = () => {
          running = undefined
        }
        running = result.then(done, done)
      }
      return { ran: true, value: await result, note }
    },
    current: () => state,
    /** Whether `call` is waiting for the person to hand back. */
    waits: (call: ComputerCall) => waiting.has(call),
  }
}

export type AgentControl = ReturnType<typeof agentControl>
