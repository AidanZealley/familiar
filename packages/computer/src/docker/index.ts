import { spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import type { FamiliarId } from '@familiar-ai/core'
import { Client, type CallToolResult } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type {
  ByteStream,
  ComputerDetail,
  ComputerHost,
  ComputerPart,
  ComputerStatus,
} from '../host.ts'
import {
  ASLEEP,
  CONTROL_TOOL,
  partOf,
  PERSON_USED,
  PROGRESS_MS,
} from '../tools.ts'
import imageJson from '../../image.json' with { type: 'json' }
import manifest from '../../package.json' with { type: 'json' }
import { coalesce } from './coalesce.ts'
import { computerImage } from './image.ts'
import {
  agentInfo,
  dockerDetail,
  inspectContainers,
  sinceOf,
} from './inspect.ts'
import {
  DOCKER_CWD,
  dockerResources,
  PARTS,
  reasonOf,
  type Owned,
} from './resources.ts'

export type DockerHostOptions = {
  /**
   * In the name and labels of everything this host makes, so hosts sharing
   * a Docker engine leave each other's computers alone: give each its own.
   * Default `default`.
   */
  hostId?: string
  /**
   * The repository of the computers' image, built from this package's
   * Dockerfile. Its other tags are removed once no container uses them, so
   * keep it for these images only. Default `COMPUTER_REPOSITORY`.
   */
  repository?: string
  /** The image's tag. Default its key, `COMPUTER_IMAGE`'s. */
  tag?: string
  /**
   * How long a computer runs without a call before it sleeps, given to each
   * computer as it's made. Default 15 minutes.
   */
  idleMs?: number
  /**
   * How many computers this host may have, or a function read each time it
   * would make one, so a setting can change it without a restart. Lowering
   * it removes none; it only stops new ones. Default 10.
   */
  maxComputers?: number | (() => number)
}

/**
 * Where the computers' image is published, named once in this package's
 * `config.image`, which `pnpm image` and the release read too.
 */
export const COMPUTER_REPOSITORY = manifest.config.image

/**
 * The computers' image, tagged with its key, a hash of what's in it, which
 * `pnpm image` commits in `image.json`: a host runs the agent it was built
 * with, and an update that changes nothing in the image keeps it, so no
 * computer is replaced. CI publishes each key once; `pnpm image` builds a
 * checkout's locally.
 */
export const COMPUTER_IMAGE = `${COMPUTER_REPOSITORY}:${imageJson.key}`

/**
 * Longer than any tool's own limit: the agent stops its own calls first.
 * It restarts on each progress, so it doesn't run while a call waits for a
 * person to hand back.
 */
const CALL_MAX_MS = 15 * 60_000

/** A control call this long without progress has an agent that stopped answering. */
const CONTROL_SILENCE_MS = 3 * PROGRESS_MS

/** How a call found its computer, if it started it. */
type Started = 'woke' | 'replaced'

/**
 * What the Familiar is told when its call started its desktop. The browser's
 * agent says itself when it has just started.
 */
const STARTED: Record<Started, string> = {
  woke: 'Your computer was asleep, so it has just started: its files are as they were, but programs that were running have stopped.',
  replaced:
    'Your computer was updated to a new version, so it has just started: its home folder is as it was, but programs that were running have stopped, and what was installed outside home is back only if apt installed it or ~/.familiar/setup.sh does.',
}

const failed = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
})

/** A result's text. */
const textOf = ({ content }: CallToolResult) =>
  content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')

/**
 * Familiars' computers as Docker containers on this machine's engine (or
 * `DOCKER_HOST`'s), through the `docker` CLI: two each, its desktop and, as
 * a sidecar the desktop can't reach, its browser. Each one's agent owns when
 * it sleeps: it ends itself after `idleMs` without a call, stopping its
 * container, whose disk is a volume (see `dockerResources`). Below, a part
 * is named by its container, which says whose it is and which.
 *
 * Everything else this host changes in Docker, one `reconcile` pass does,
 * one pass at a time, making what's wanted true. What's wanted is two
 * values: `wanted`, the Familiars that should have computers, which only
 * `sync` sets, and `awake`, the parts calls are waiting to run, which
 * only `call` adds to. Nothing else makes, starts, stops or removes
 * anything, so no two changes ever cross. Until the first `sync`, who
 * should have a computer isn't known (not "nobody"), so the first pass
 * waits for it: nothing is removed, made or woken before then.
 *
 * The host belongs to the one `computer` plugin it's given, in one
 * workspace, which closes it as the workspace closes.
 *
 * The host reaches each agent over a `docker exec` into its socket, so a
 * computer needs no port. Computers have no network: their only way out is
 * a proxy container, public internet only (see `dockerResources`).
 */
export function dockerHost(options: DockerHostOptions = {}): ComputerHost {
  const {
    hostId = 'default',
    repository = COMPUTER_REPOSITORY,
    tag = imageJson.key,
    idleMs = 15 * 60_000,
    maxComputers = 10,
  } = options
  const image = computerImage(repository, tag)
  const resources = dockerResources(hostId, {
    image: `${repository}:${tag}`,
    idleMs,
  })

  /** Settles with the first `sync`'s list. */
  let known!: (familiars: ReadonlySet<FamiliarId>) => void
  /** Who should have computers, once the first `sync` has said. */
  let wanted = new Promise<ReadonlySet<FamiliarId>>(
    (resolve) => (known = resolve),
  )
  /** Each part a call is waiting to run: whose, and whether to restart it. */
  let awake = new Map<string, { familiar: FamiliarId; restart: boolean }>()
  /**
   * The host's lifetime, which only `close` ends. A pass after it changes
   * nothing, so no call, or retry of one, wakes or connects to a computer.
   */
  const life = new AbortController()
  const closing = new Promise<undefined>((resolve) =>
    life.signal.addEventListener('abort', () => resolve(undefined)),
  )

  const maxNow = () =>
    typeof maxComputers === 'function' ? maxComputers() : maxComputers
  /** Why this host can't give `familiar` a computer, if it's full without. */
  const full = async (familiar: FamiliarId) => {
    const max = maxNow()
    const having = new Set(
      (await resources.containers()).flatMap((owned) => owned.familiar ?? []),
    )
    const count = having.size
    return !having.has(familiar) && count >= max
      ? `This machine allows ${max} computer${max === 1 ? '' : 's'} at most, and Familiars have ${count}. Remove another Familiar's computer, or raise the limit.`
      : undefined
  }

  /** Whether this process made the proxy, so it runs this host's image. */
  let proxyMade = false

  /**
   * Makes what's wanted at its start true, once it's known. `answers`, for
   * each part a call waits on: how it started it, if it did, or why it
   * can't run. `failed`: what Docker failed to do, if anything.
   */
  const pass = async () => {
    const wantedNow = wanted
    const waiting = awake
    awake = new Map()
    const answers = new Map<string, { started?: Started } | string>()
    // Before the first sync, the list it will give: never "nobody". Once
    // the host has closed, nothing.
    const want = await Promise.race([wantedNow, closing])
    if (!want || life.signal.aborted) {
      for (const name of waiting.keys()) {
        answers.set(name, 'This computer host has closed.')
      }
      return { answers, failed: undefined }
    }
    const ready = image.state.state === 'ready'
    let failed: unknown

    /**
     * Makes `familiar`'s `part` if it's missing and, if a call waits on it
     * (`restart` is set), runs it. One from an earlier image is made again,
     * on the same disk, as it wakes.
     */
    const converge = async (
      familiar: FamiliarId,
      part: ComputerPart,
      restart?: boolean,
    ) => {
      const name = resources.container(familiar, part)
      let found: Owned | undefined = (
        await resources.containers(familiar)
      ).find((owned) => owned.part === part)
      const outdated =
        restart !== undefined &&
        found &&
        !found.running &&
        (await resources.outdated(found.name))
      if (outdated) {
        await resources.remove('container', found!.name)
        found = undefined
      }
      if (!found) {
        const reason = await full(familiar)
        if (reason) {
          return reason
        }
        await resources.createPart(familiar, part)
      }
      if (restart === undefined || (found?.running && !restart)) {
        return {}
      }
      if (found?.running) {
        await resources.stop(name)
      }
      await resources.start(name)
      if (outdated) {
        void image.removeOld()
      }
      return { started: outdated ? 'replaced' : 'woke' } as const
    }

    try {
      const unwanted = ({ familiar }: Owned) =>
        familiar === undefined ? !want.size : !want.has(familiar)
      const containers = await resources.containers()
      for (const container of containers.filter(unwanted)) {
        await resources.remove('container', container.name)
      }
      for (const volume of (await resources.volumes()).filter(unwanted)) {
        await resources.remove('volume', volume.name)
      }
      // Before any computer, which would make the socket volume unlabelled.
      const hasProxy = containers.some(({ familiar }) => familiar === undefined)
      if (ready && want.size && !(proxyMade && hasProxy)) {
        await resources.remakeProxy()
        proxyMade = true
      }
      for (const [name, { familiar }] of waiting) {
        if (!want.has(familiar)) {
          answers.set(name, "This Familiar's computer is turned off.")
        } else if (!ready) {
          answers.set(name, "This Familiar's computer is still being set up.")
        }
      }
      for (const familiar of ready ? want : []) {
        for (const part of PARTS) {
          const name = resources.container(familiar, part)
          const answer = await converge(
            familiar,
            part,
            waiting.get(name)?.restart,
          ).catch((error: unknown) => {
            failed ??= error
            return reasonOf(error)
          })
          answers.set(name, answer)
        }
      }
    } catch (error) {
      failed = error
      for (const name of waiting.keys()) {
        answers.set(name, reasonOf(error))
      }
    }
    return { answers, failed }
  }

  /** The pass that will read what's wanted now. */
  const reconcile = coalesce(pass)
  const checkedPass = async () => {
    const { failed } = await reconcile()
    if (failed) {
      throw new Error(reasonOf(failed), { cause: failed })
    }
  }

  /** Waits for the pass that runs the part: how it started it, if it did. */
  const wake = async (familiar: FamiliarId, name: string, restart: boolean) => {
    awake.set(name, {
      familiar,
      restart: restart || (awake.get(name)?.restart ?? false),
    })
    const answer = (await reconcile()).answers.get(name)!
    if (typeof answer === 'string') {
      throw new Error(answer)
    }
    return answer.started
  }

  type Connection = {
    client: Client
    started: Started | undefined
    gone: Promise<void>
  }
  /**
   * Each awake part's connection, shared by every call so it's woken or restarted once for all of them. Only an entry's own end
   * removes it: failing to connect, before its awaiters hear why, or its
   * exec ending, before its `gone` settles.
   */
  const clients = new Map<string, Promise<Connection>>()
  const open = (familiar: FamiliarId, name: string, restart: boolean) => {
    const connection = wake(familiar, name, restart).then(async (started) => {
      const { client, closed } = await connect(name)
      return {
        client,
        started,
        gone: closed.then(() => void clients.delete(name)),
      }
    })
    const entry = connection.catch((error: unknown) => {
      clients.delete(name)
      throw error
    })
    clients.set(name, entry)
    return entry
  }
  const connect = async (name: string) => {
    const client = new Client({ name: 'familiar', version: '1.0.0' })
    const closed = new Promise<void>((resolve) => (client.onclose = resolve))
    try {
      await client.connect(
        new StdioClientTransport({
          command: 'docker',
          args: resources.agentCommand(name),
          env: process.env as Record<string, string>,
          cwd: DOCKER_CWD,
        }),
      )
    } catch (error) {
      await client.close().catch(() => {})
      throw error
    }
    return { client, closed }
  }
  /** The client for looking at a part, if it's connected. */
  const looking = (familiar: FamiliarId, part: ComputerPart) =>
    clients
      .get(resources.container(familiar, part))
      ?.then(({ client }) => client)

  type CallOptions = {
    signal?: AbortSignal
    /** Without progress; each progress restarts it. */
    timeout: number
    onprogress?: () => void
  }

  /**
   * One try at running `tool`: its result, or `retry` when it never reached
   * the agent (it couldn't connect, or the agent was going to sleep). A
   * call that may have started is never retried: its failure is thrown, as
   * an action may not be safe to repeat.
   */
  const attempt = async (
    familiar: FamiliarId,
    part: ComputerPart,
    restart: boolean,
    tool: string,
    args: Record<string, unknown>,
    options: CallOptions,
  ): Promise<
    { result: CallToolResult; started?: Started } | { retry: string }
  > => {
    const name = resources.container(familiar, part)
    const cached = clients.get(name)
    const connected = await (cached ?? open(familiar, name, restart)).then(
      (connection) => ({ connection }),
      (error: unknown) => ({ retry: reasonOf(error) }),
    )
    if ('retry' in connected) {
      return connected
    }
    const { client, started, gone } = connected.connection
    const result = (await client.callTool(
      { name: tool, arguments: args },
      { ...options, resetTimeoutOnProgress: true },
    )) as CallToolResult
    if (result._meta?.[ASLEEP]) {
      void client.close()
      await gone
      return { retry: 'it went to sleep as it woke' }
    }
    return { result, started: cached ? undefined : started }
  }

  /**
   * Runs `tool` on the familiar's `part`, making or waking it first, or
   * answers why it couldn't, having run nothing.
   */
  const run = async (
    familiar: FamiliarId,
    part: ComputerPart,
    tool: string,
    args: Record<string, unknown>,
    options: CallOptions,
  ): Promise<
    { result: CallToolResult; started?: Started } | { failed: CallToolResult }
  > => {
    const { state } = image
    if (state.state === 'setting-up') {
      return {
        failed: failed(
          'Your computer is still being set up: its software is downloading. Try again in a few minutes.',
        ),
      }
    }
    if (state.state === 'unavailable') {
      return {
        failed: failed(`Computers aren't available here: ${state.reason}`),
      }
    }
    // Once more on a restarted computer, unless another call connected.
    const first = await attempt(familiar, part, false, tool, args, options)
    const answer =
      'retry' in first
        ? await attempt(familiar, part, true, tool, args, options)
        : first
    return 'retry' in answer
      ? {
          failed: failed(
            `Your ${part === 'browser' ? 'browser' : 'computer'} couldn't start, so nothing ran: ${answer.retry}`,
          ),
        }
      : answer
  }

  /** What the agents of `familiar`'s running `parts` tell of it, together. */
  const partsInfo = async (
    familiar: FamiliarId,
    parts: ComputerPart[],
  ): Promise<ComputerDetail> => {
    const told = await Promise.all(
      parts.map(async (part) => ({
        part,
        info: await agentInfo(looking(familiar, part)),
      })),
    )
    const doing = told.flatMap(({ part, info }) =>
      (info.doing ?? []).map((call) => ({ ...call, part })),
    )
    return {
      ...Object.assign({}, ...told.map(({ info }) => info)),
      doing: doing.length ? doing : undefined,
      lastUsed: doing.length
        ? undefined
        : told
            .flatMap(({ info }) => info.lastUsed ?? [])
            .sort()
            .at(-1),
      control: Object.fromEntries(
        told.map(({ part, info }) => [part, info.control]),
      ),
    }
  }

  const status = async (familiar: FamiliarId): Promise<ComputerStatus> => {
    const { state } = image
    if (state.state !== 'ready') {
      return state
    }
    try {
      const found = await resources.containers(familiar)
      const awake = PARTS.filter((part) =>
        found.some((owned) => owned.part === part && owned.running),
      )
      if (awake.length) {
        return { state: 'running', awake }
      }
      if (found.length) {
        return { state: 'asleep' }
      }
      const reason = await full(familiar)
      return reason ? { state: 'unavailable', reason } : { state: 'none' }
    } catch (error) {
      return { state: 'unavailable', reason: reasonOf(error) }
    }
  }

  return {
    call: async (familiar, tool, args, signal, onWait) => {
      let waiting = false
      const part = partOf(tool)
      const answer = await run(familiar, part, tool, args, {
        signal,
        timeout: CALL_MAX_MS,
        // Only a call waiting for a person to hand back gets progress.
        onprogress: () => {
          if (!waiting) {
            waiting = true
            onWait?.()
          }
        },
      })
      if ('failed' in answer) {
        return answer.failed
      }
      const { result, started } = answer
      // A person who used the computer meanwhile is news enough, unless it
      // was replaced: what changed in it is news to them too.
      const told =
        part === 'desktop' &&
        (started === 'replaced' ||
          (started === 'woke' && !result._meta?.[PERSON_USED]))
      return told
        ? {
            ...result,
            content: [
              { type: 'text', text: STARTED[started!] },
              ...result.content,
            ],
          }
        : result
    },

    control: async (familiar, part, signal) => {
      // The agent's first progress says the person has control; the call
      // lasts until `signal` cancels it, or the connection ends.
      let held!: () => void
      const holding = new Promise<'held'>(
        (resolve) => (held = () => resolve('held')),
      )
      const call = run(
        familiar,
        part,
        CONTROL_TOOL,
        {},
        {
          signal,
          timeout: CONTROL_SILENCE_MS,
          onprogress: () => held(),
        },
      )
      const first = await Promise.race([holding, call])
      if (first !== 'held') {
        throw new Error(textOf('failed' in first ? first.failed : first.result))
      }
      return {
        ended: call.then(
          () => {},
          () => {},
        ),
      }
    },

    screen: async (familiar, part, signal) => {
      // The viewer going or the host closing kills its Docker processes;
      // the exec also ends by itself when the computer stops, since Docker
      // ends an exec with its container.
      const watching = AbortSignal.any([signal, life.signal])
      const name = resources.container(familiar, part)
      const found = (await resources.containers(familiar, watching)).find(
        (owned) => owned.name === name,
      )
      if (!found?.running || watching.aborted) {
        return undefined
      }
      const exec = spawn('docker', resources.screenCommand(name), {
        cwd: DOCKER_CWD,
        stdio: ['pipe', 'pipe', 'ignore'],
        signal: watching,
      })
      // The abort's, or Docker missing: either way the stream just ends.
      exec.on('error', () => {})
      return {
        readable: Readable.toWeb(exec.stdout) as ReadableStream<
          Uint8Array<ArrayBuffer>
        >,
        writable: Writable.toWeb(exec.stdin),
      } satisfies ByteStream
    },

    sync: async (familiars) => {
      const list = new Set(familiars)
      wanted = Promise.resolve(list)
      known(list)
      // Read first: the image may arrive during the pass, too late for it.
      const ready = image.state.state === 'ready'
      await checkedPass()
      // Computers are made once their image is here.
      if (familiars.length && !ready) {
        await image.ready
        await checkedPass()
      }
    },

    status,

    inspect: async (familiar) => {
      const current = await status(familiar)
      if (current.state !== 'running' && current.state !== 'asleep') {
        return { status: current }
      }
      const running = current.state === 'running' ? current.awake : []
      const [detail, info] = await Promise.all([
        resources
          .containers(familiar)
          .then((found) => dockerDetail(found.map(({ name }) => name)))
          .catch((): ComputerDetail => ({})),
        partsInfo(familiar, running),
      ])
      return { status: current, ...detail, ...info }
    },

    summary: async () => {
      let owned, inspected
      try {
        owned = await resources.containers()
        inspected = await inspectContainers(owned.map(({ name }) => name))
      } catch (error) {
        throw new Error(reasonOf(error), { cause: error })
      }
      const familiars = new Set(owned.flatMap(({ familiar }) => familiar ?? []))
      return {
        max: maxNow(),
        computers: await Promise.all(
          [...familiars].map(async (familiar) => {
            const parts = owned.filter((part) => part.familiar === familiar)
            const running = parts.flatMap((owned) =>
              owned.running ? owned.part : [],
            )
            const { doing, lastUsed } = await partsInfo(familiar, running)
            return {
              familiar,
              state: running.length
                ? ('running' as const)
                : ('asleep' as const),
              since: sinceOf(
                inspected.filter((found) =>
                  parts.some(({ name }) => found.Name === `/${name}`),
                ),
              ),
              doing,
              lastUsed,
            }
          }),
        ),
      }
    },

    close: async () => {
      life.abort()
      image.close()
      for (const entry of clients.values()) {
        // Once it's connected, if it's still connecting.
        void entry.then(({ client }) => client.close()).catch(() => {})
      }
      // Once the pass under way, if any, has finished; none after it acts.
      await reconcile()
    },
  }
}
