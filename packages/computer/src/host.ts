import type { FamiliarId } from '@familiar-ai/core'
import type { CallToolResult } from '@modelcontextprotocol/client'

/**
 * Where Familiars' computers run, such as `dockerHost()`. It owns
 * everything that runs: whether each computer exists, is running or asleep,
 * and when it sleeps. The plugin only tells it who should have one. A host
 * belongs to one `computer` plugin in one workspace, which closes it when
 * the workspace closes.
 */
export type ComputerHost = {
  /**
   * Runs a computer tool on the Familiar's computer, making or waking it
   * first. A result that couldn't run says why (no Docker, say), and one that
   * woke the computer, or made it again from a new image, says so, with
   * what was restored. Throws if the computer stopped answering
   * during the call, or when `signal` stops it. An action made while a
   * person has control waits for them to hand back, without its time limit
   * running, calling `onWait` once as it starts to wait; it then doesn't
   * run, and its result says so.
   */
  call(
    familiar: FamiliarId,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    onWait?: () => void,
  ): Promise<CallToolResult>
  /**
   * Gives a person control of a part of the Familiar's computer, making or
   * waking it first: resolves once they have it, with `ended`, which settles when
   * control has ended. It ends when `signal` aborts, the part stops or stops
   * answering, or the host closes. While it lasts the part stays awake and
   * the Familiar's actions there wait, as do its looks at the browser.
   * Rejects, saying why, if someone else has control or it can't run.
   */
  control(
    familiar: FamiliarId,
    part: ComputerPart,
    signal: AbortSignal,
  ): Promise<{ ended: Promise<void> }>
  /**
   * The Familiars that should have computers: makes any missing, and removes
   * any other's, disk included. Idempotent; when calls overlap, the latest
   * list wins.
   */
  sync(familiars: readonly FamiliarId[]): Promise<void>
  /**
   * The part's screen as it is now, for a person watching: the display's
   * VNC (RFB) bytes both ways, which a viewer such as noVNC speaks, or
   * undefined if it isn't running. Never wakes it or keeps it awake. Ends
   * when the part stops, the host closes or
   * `signal` aborts; each call is its own stream.
   */
  screen(
    familiar: FamiliarId,
    part: ComputerPart,
    signal: AbortSignal,
  ): Promise<ByteStream | undefined>
  /** Cheap enough to poll. */
  status(familiar: FamiliarId): Promise<ComputerStatus>
  /**
   * The Familiar's computer in detail, read now, for a person looking at
   * it. A host fills in what it can tell; it never wakes a sleeping one.
   */
  inspect(familiar: FamiliarId): Promise<ComputerDetail>
  /** Every computer on this host, for an overview. */
  summary(): Promise<ComputersSummary>
  /**
   * Stops its background work and closes its connections to computers.
   * Never removes a computer or its disk: they're there when a host opens
   * again. Safe to call twice; make no more calls after it.
   */
  close(): Promise<void>
}

/**
 * A Familiar's computer is two machines, each with its own screen, which
 * sleep and wake apart: its desktop, with its shell and files, and its
 * browser, which the desktop can't reach.
 */
export type ComputerPart = 'desktop' | 'browser'

/**
 * Who has a part: the Familiar, a person (who took it over, or is taking
 * it), or the Familiar again but not yet told (the person handed it back).
 */
export type ComputerControl = 'familiar' | 'person' | 'returned'

/**
 * A Familiar's computer: running (with the parts that are), asleep (stopped, its disk kept), being set
 * up (its image downloading), none, or unavailable on this host and why,
 * such as Docker not being installed or the host having as many computers
 * as it allows.
 */
export type ComputerStatus =
  | { state: 'running'; awake: ComputerPart[] }
  | { state: 'asleep' | 'setting-up' | 'none' }
  | { state: 'unavailable'; reason: string }

/** Bytes both ways, such as a computer's screen. */
export type ByteStream = {
  readable: ReadableStream<Uint8Array<ArrayBuffer>>
  writable: WritableStream<Uint8Array<ArrayBuffer>>
}

/** Some amount in use against its limit, such as memory in bytes. */
export type Usage = { used: number; limit?: number }

/**
 * A call running on a computer: its tool and a short target, such as the
 * URL or command, and whether it's waiting for a person to hand the
 * computer back.
 */
export type ComputerCall = {
  tool: string
  target?: string
  waiting?: true
  /** Which part runs it, as the host tells it. */
  part?: ComputerPart
}

/**
 * A Familiar's computer in detail. Every field is optional: each host fills
 * in what it can tell, and the rest is left out rather than guessed.
 * Times are ISO 8601.
 */
export type ComputerDetail = {
  /** Who has each part that's running. */
  control?: Partial<Record<ComputerPart, ComputerControl>>
  status?: ComputerStatus
  /** The calls running on it now, each part's oldest first. */
  doing?: ComputerCall[]
  /** When it last started, or while asleep, when it went to sleep. */
  since?: string
  /** When its last call ended, if none is running. */
  lastUsed?: string
  /** CPUs, such as 0.25 of 2. */
  cpu?: Usage
  /** Bytes. */
  memory?: Usage
  /** Processes and threads. */
  processes?: Usage
  /** Bytes its disk (its home) holds. */
  disk?: Usage
  /** The programs running, the most memory (bytes) first. */
  programs?: { command: string; memory?: number }[]
  /** The browser's open tabs. */
  tabs?: { title: string; url: string }[]
  system?: { os?: string; architecture?: string }
  /**
   * What's installed beyond its image, which comes back when it's made
   * again from a newer one: packages with their one-line summaries, and
   * whether it has a setup script for the rest.
   */
  installed?: { packages: { name: string; summary?: string }[]; setup: boolean }
  /** How putting that back went, if this computer was made again with any. */
  restored?: ComputerRestore
}

/**
 * How a computer made again from a newer image put back what had been
 * installed on it: when, which packages it reinstalled and which it
 * couldn't, how the setup script went if there is one, and whether it was
 * stopped at its time limit.
 */
export type ComputerRestore = {
  at: string
  installed: string[]
  missed: string[]
  setup?: 'ran' | 'failed' | 'stopped'
  stopped?: true
}

/** One Familiar's computer in a host's overview. */
export type ComputerSummary = Pick<
  ComputerDetail,
  'doing' | 'since' | 'lastUsed'
> & { familiar: FamiliarId; state: 'running' | 'asleep' }

/** A host's computers: how many it allows, and each one it has. */
export type ComputersSummary = { max?: number; computers: ComputerSummary[] }
