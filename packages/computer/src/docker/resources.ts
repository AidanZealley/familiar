import { execFile } from 'node:child_process'
import { homedir, networkInterfaces, userInfo } from 'node:os'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import type { FamiliarId } from '@familiar-ai/core'
import type { ComputerPart } from '../host.ts'
import {
  AGENT_SOCKET,
  DISPLAY_SOCKET,
  PROXY_ENTRY,
  PROXY_PORT,
} from '../agent/layout.ts'
import { PROXY_LOG_DIR } from './proxy-log.ts'
import { OWN_ADDRESSES, PROXY_SOCKET } from './proxy.ts'

/**
 * Where every Docker CLI process runs: the user's home, never inside an
 * install, data or temporary folder, which a process outliving the host
 * would keep from being deleted on Windows.
 */
export const DOCKER_CWD = homedir()
/** Where each part's home is: its disk, kept while it sleeps. */
export const HOME = '/home/computer'
const HOST_LABEL = 'familiar-ai.host'
const FAMILIAR_LABEL = 'familiar-ai.familiar'
/** Which part of its Familiar's computer it is: without one, the desktop. */
const PART_LABEL = 'familiar-ai.part'

/** Both parts of a Familiar's computer. */
export const PARTS: readonly ComputerPart[] = ['desktop', 'browser']

const exec = promisify(execFile)

/**
 * Runs the Docker CLI, which honours `DOCKER_HOST` (such as `ssh://…`) and
 * Docker contexts, killed if `signal` aborts.
 */
const dockerUntil = async (signal: AbortSignal | undefined, args: string[]) =>
  (
    await exec('docker', args, {
      cwd: DOCKER_CWD,
      maxBuffer: 16 * 1024 * 1024,
      signal,
    })
  ).stdout.trim()

/** Runs the Docker CLI, which honours `DOCKER_HOST` (such as `ssh://…`) and Docker contexts. */
export const docker = (...args: string[]) => dockerUntil(undefined, args)

/** Why Docker couldn't do something, for the person or the model. */
export function reasonOf(error: unknown) {
  const { code, stderr } = error as { code?: string; stderr?: string }
  if (code === 'ENOENT') {
    return 'Install Docker to give Familiars computers.'
  }
  // The system engine's socket refused this account: the docker group
  // grants it. A process keeps the groups its login started with, and
  // Familiar's service lingers past logging out, hence rebooting. Other
  // sockets, such as rootless Docker's, keep Docker's own message.
  if (
    process.platform === 'linux' &&
    /permission denied/i.test(stderr ?? '') &&
    /\/(var\/)?run\/docker\.sock\b/.test(stderr ?? '')
  ) {
    return `Familiar isn't allowed to use Docker. Add ${userInfo().username}, the account Familiar runs as, to the docker group (sudo usermod -aG docker ${userInfo().username}), then reboot the machine Familiar runs on so it picks that up.`
  }
  return (
    stderr?.trim() || (error instanceof Error ? error.message : String(error))
  )
}

/** A container or volume this host made: its Familiar's, unless shared. */
export type Owned = {
  name: string
  familiar?: FamiliarId
  part: ComputerPart
  running?: boolean
}

/** What sets a part's container apart: its limits, and what it may do. */
const LIMITS: Record<ComputerPart, string[]> = {
  // Its user has sudo, to install what it needs.
  desktop: ['--memory', '4g', '--cpus', '2', '--pids-limit', '512'],
  // It opens any site and holds the sessions, so it can gain nothing.
  browser: [
    '--memory',
    '3g',
    '--cpus',
    '2',
    '--pids-limit',
    '512',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
  ],
}

/**
 * What one host ID has on the Docker engine, and how each piece is made:
 * for each Familiar, a container and a home volume for each part of its
 * computer, and the shared proxy with its socket's and log's volumes. The browser's
 * home holds its profile, and no other container mounts it. Everything is named and labelled with the host ID, and
 * found only by its labels, never by name, so nothing another host or
 * person made is used or removed. It keeps no state: Docker is the record.
 */
export function dockerResources(
  hostId: string,
  { image, idleMs }: { image: string; idleMs: number },
) {
  const prefix = `familiar-${hostId}`
  const proxy = `${prefix}-proxy`
  /** The volume that holds the proxy's socket. */
  const proxyDir = `${prefix}-proxy-socket`
  /** The volume that holds the proxy's log, which only the proxy mounts. */
  const proxyLogs = `${prefix}-proxy-log`
  const container = (familiar: FamiliarId, part: ComputerPart) =>
    `${prefix}-${familiar}${part === 'browser' ? '-browser' : ''}`
  /** This host's labels, and `familiar`'s, if given. */
  const labels = (familiar?: FamiliarId) => [
    `${HOST_LABEL}=${hostId}`,
    ...(familiar === undefined ? [] : [`${FAMILIAR_LABEL}=${familiar}`]),
  ]
  const labelled = (familiar?: FamiliarId, part?: ComputerPart) =>
    [...labels(familiar), ...(part ? [`${PART_LABEL}=${part}`] : [])].flatMap(
      (label) => ['--label', label],
    )

  /** This host's containers or volumes, and only `familiar`'s, if given. */
  const list = async (
    kind: 'container' | 'volume',
    familiar?: FamiliarId,
    signal?: AbortSignal,
  ): Promise<Owned[]> =>
    (
      await dockerUntil(signal, [
        kind,
        'ls',
        ...(kind === 'container' ? ['--all'] : []),
        ...labels(familiar).flatMap((label) => ['--filter', `label=${label}`]),
        '--format',
        kind === 'container'
          ? `{{.Names}}\t{{.Label "${FAMILIAR_LABEL}"}}\t{{.Label "${PART_LABEL}"}}\t{{.State}}`
          : `{{.Name}}\t{{.Label "${FAMILIAR_LABEL}"}}\t{{.Label "${PART_LABEL}"}}`,
      ])
    )
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name, familiar, part, state] = line.split('\t')
        return {
          name: name!,
          familiar: familiar ? (Number(familiar) as FamiliarId) : undefined,
          part: part === 'browser' ? 'browser' : 'desktop',
          running: state === 'running',
        }
      })

  /**
   * Makes the volume `name` unless this host has it. One by that name that
   * isn't this host's fails instead of being used, as Docker would quietly
   * use it. Docker itself refuses a container's name that's taken.
   */
  const ensureVolume = async (
    name: string,
    familiar?: FamiliarId,
    part?: ComputerPart,
  ) => {
    if ((await list('volume', familiar)).some((owned) => owned.name === name)) {
      return
    }
    if (
      await docker('volume', 'inspect', name).then(
        () => true,
        () => false,
      )
    ) {
      throw new Error(
        `Docker already has a volume called ${name} that this Familiar host didn't make, so it won't use or remove it. Rename or remove it, or give this host another hostId.`,
      )
    }
    await docker('volume', 'create', ...labelled(familiar, part), name)
  }

  return {
    container,
    /**
     * This host's containers, and only `familiar`'s, if given. Rejects if
     * `signal` aborts.
     */
    containers: (familiar?: FamiliarId, signal?: AbortSignal) =>
      list('container', familiar, signal),
    volumes: () => list('volume'),

    /**
     * Makes the proxy again, and its volumes if missing, so it runs
     * this host's image and knows this machine's current addresses (with
     * `DOCKER_HOST` on another machine, this one's, not the engine's).
     */
    remakeProxy: async () => {
      await ensureVolume(proxyDir)
      await ensureVolume(proxyLogs)
      if ((await list('container')).some(({ name }) => name === proxy)) {
        await docker('rm', '--force', proxy)
      }
      const own = Object.values(networkInterfaces()).flatMap((addresses) =>
        (addresses ?? []).map(({ address }) => address),
      )
      await docker(
        'run',
        '--detach',
        '--name',
        proxy,
        ...labelled(),
        '--restart',
        'unless-stopped',
        '--init',
        // Its way out is Docker's default network; it listens only on its
        // socket, so nothing there can use it.
        '--volume',
        `${proxyDir}:${dirname(PROXY_SOCKET)}`,
        '--volume',
        `${proxyLogs}:${PROXY_LOG_DIR}`,
        '--env',
        `${OWN_ADDRESSES}=${own.join(',')}`,
        '--entrypoint',
        'node',
        image,
        PROXY_ENTRY,
      )
    },

    /**
     * Makes the container of `familiar`'s `part`, stopped, on the disk it
     * has, if any. It has no network, so neither part reaches the other: its
     * agent passes its local proxy port on to the proxy's socket, its only
     * way out. Its agent ends itself after `idleMs` without a call, which
     * stops it: it sleeps.
     */
    createPart: async (familiar: FamiliarId, part: ComputerPart) => {
      const name = container(familiar, part)
      const disk = `${name}-home`
      await ensureVolume(disk, familiar, part)
      const hostname = name.slice(prefix.length + 1)
      const proxyUrl = `http://127.0.0.1:${PROXY_PORT}`
      await docker(
        'create',
        '--name',
        name,
        '--hostname',
        `familiar-${hostname}`,
        // With no network Docker omits this entry; sudo resolves its hostname.
        '--add-host',
        `familiar-${hostname}:127.0.0.1`,
        ...labelled(familiar, part),
        '--network',
        'none',
        '--init',
        // So one Familiar can't starve the machine or the others.
        ...LIMITS[part],
        // Chromium's shared memory; Docker's default 64 MB crashes big pages.
        '--shm-size',
        '1g',
        '--volume',
        `${disk}:${HOME}`,
        '--volume',
        `${proxyDir}:${dirname(PROXY_SOCKET)}:ro`,
        ...['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].flatMap(
          (variable) => ['--env', `${variable}=${proxyUrl}`],
        ),
        image,
        '--part',
        part,
        '--idle-ms',
        String(idleMs),
        '--proxy-socket',
        PROXY_SOCKET,
      )
    },

    /** Starts the container `name`. */
    start: (name: string) => docker('start', name),
    /** Stops the container `name`, killing it if it takes over 5 seconds. */
    stop: (name: string) => docker('stop', '--time', '5', name),
    /** Removes a container or volume, even a running or used one. */
    remove: (kind: 'container' | 'volume', name: string) =>
      docker(kind, 'rm', '--force', name),

    /**
     * Whether the container `name` was made from another image than the one
     * `image` names now, compared by ID, so a moved tag counts too.
     */
    outdated: async (name: string) => {
      const [made, current] = await Promise.all([
        docker('container', 'inspect', '--format', '{{.Image}}', name),
        docker('image', 'inspect', '--format', '{{.Id}}', image),
      ])
      return made !== current
    },

    /**
     * The command whose stdio reaches the agent in the container `name`.
     * `socat` retries for up to a minute while one that has just started
     * opens its socket.
     */
    agentCommand: (name: string) => [
      'exec',
      '--interactive',
      name,
      'socat',
      '-',
      `UNIX-CONNECT:${AGENT_SOCKET},retry=600,interval=0.1`,
    ],

    /**
     * The command whose stdio is the display of the container `name`, as the
     * image's user, who owns its socket. Like any exec, it never starts a
     * stopped container, and ends when its container stops. It never retries:
     * a `socat` still connecting doesn't notice its stdin closing, so it
     * would outlive a viewer who left. One that's still starting simply has
     * no screen yet, and its viewer asks again.
     */
    screenCommand: (name: string) => [
      'exec',
      '--interactive',
      '--user',
      'computer',
      name,
      'socat',
      '-',
      `UNIX-CONNECT:${DISPLAY_SOCKET}`,
    ],
  }
}
