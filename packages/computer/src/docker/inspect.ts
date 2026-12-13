import type { CallToolResult, Client } from '@modelcontextprotocol/client'
import type { ComputerDetail, Usage } from '../host.ts'
import { INFO_TOOL, type ComputerInfo } from '../tools.ts'
import { docker, HOME } from './resources.ts'

/** Longer and the disk is left out, so a big home never slows the popover. */
const DISK_MAX_SECONDS = 1
/** How long a look waits for an agent's activity, tabs and system. */
const INFO_MAX_MS = 2000
const PROGRAMS_MAX = 50
const COMMAND_MAX = 120

/** Docker's sizes, such as `1.5GiB` or `900kB`, in bytes. */
const UNITS: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  kib: 2 ** 10,
  mib: 2 ** 20,
  gib: 2 ** 30,
  tib: 2 ** 40,
}
export function bytesOf(size: string) {
  const [, amount, unit] = /^([\d.]+)\s*([a-z]+)$/i.exec(size.trim()) ?? []
  const scale = unit && UNITS[unit.toLowerCase()]
  return amount && scale ? Math.round(Number(amount) * scale) : undefined
}

/** A Docker time, unless it's the zero time of something that never happened. */
const timeOf = (time: string | undefined) =>
  time && !time.startsWith('0001-') ? new Date(time).toISOString() : undefined

type Inspected = {
  Name: string
  State: { Running: boolean; StartedAt?: string; FinishedAt?: string }
  HostConfig: { Memory?: number; NanoCpus?: number; PidsLimit?: number }
}

/** Containers as `docker inspect` describes them. */
export const inspectContainers = async (names: string[]) =>
  names.length
    ? (JSON.parse(
        await docker('container', 'inspect', ...names),
      ) as Inspected[])
    : []

/**
 * When a computer, of the containers of its parts, last started, or if all
 * are stopped, when it stopped.
 */
export const sinceOf = (parts: Inspected[]) => {
  const running = parts.filter(({ State }) => State.Running)
  return running.length
    ? running
        .flatMap(({ State }) => timeOf(State.StartedAt) ?? [])
        .sort()
        .at(0)
    : parts
        .flatMap(({ State }) => timeOf(State.FinishedAt) ?? [])
        .sort()
        .at(-1)
}

/** Amounts in use together, their limit only if each has one. */
const sum = (usages: Usage[]): Usage | undefined =>
  usages.length
    ? {
        used: usages.reduce((total, { used }) => total + used, 0),
        limit: usages.every(({ limit }) => limit)
          ? usages.reduce((total, { limit }) => total + limit!, 0)
          : undefined,
      }
    : undefined

/**
 * What Docker can tell of a computer, from the containers of its parts
 * together, all read at once: about a second, as `docker stats` samples its
 * CPU. A stopped one is only inspected, which never starts it. Anything
 * Docker can't answer is left out.
 */
export async function dockerDetail(
  names: string[],
): Promise<Omit<ComputerDetail, 'status' | 'doing' | 'lastUsed'>> {
  const parts = await inspectContainers(names)
  const used = await Promise.all(
    parts.filter(({ State }) => State.Running).map(usageOf),
  )
  const all = <T>(values: (T | undefined)[]) =>
    values.filter((value) => value !== undefined)
  const programs = all(used.map(({ programs }) => programs)).flat()
  return {
    since: sinceOf(parts),
    cpu: sum(all(used.map(({ cpu }) => cpu))),
    processes: sum(all(used.map(({ processes }) => processes))),
    memory: sum(all(used.map(({ memory }) => memory))),
    disk: sum(all(used.map(({ disk }) => disk))),
    programs: programs.length
      ? programs.sort((a, b) => b.memory - a.memory).slice(0, PROGRAMS_MAX)
      : undefined,
  }
}

/** What one running container uses, and the programs in it. */
async function usageOf(container: Inspected) {
  const name = container.Name.slice(1)
  const limits = container.HostConfig
  const optional = <T>(read: Promise<T>) => read.catch(() => undefined)
  const [stats, top, disk] = await Promise.all([
    optional(
      docker('stats', '--no-stream', '--format', '{{json .}}', name).then(
        (line) =>
          JSON.parse(line) as {
            CPUPerc: string
            MemUsage: string
            PIDs: string
          },
      ),
    ),
    optional(docker('top', name, '-eo', 'pid,rss,args')),
    optional(
      docker(
        'exec',
        name,
        'timeout',
        String(DISK_MAX_SECONDS),
        'du',
        '-sxb',
        HOME,
      ),
    ),
  ])
  const cpus = limits.NanoCpus ? limits.NanoCpus / 1e9 : undefined
  const memory = stats && bytesOf(stats.MemUsage.split('/')[0]!)
  const diskUsed = disk ? Number.parseInt(disk, 10) : Number.NaN
  return {
    cpu: stats && {
      used: Number.parseFloat(stats.CPUPerc) / 100,
      limit: cpus,
    },
    processes: stats && {
      used: Number(stats.PIDs),
      limit: limits.PidsLimit || undefined,
    },
    memory:
      memory === undefined
        ? undefined
        : { used: memory, limit: limits.Memory || undefined },
    disk: Number.isFinite(diskUsed) ? { used: diskUsed } : undefined,
    programs: top ? programsOf(top) : undefined,
  }
}

/**
 * `docker top`'s `pid,rss,args` rows as programs (ps's CPU is an average
 * over each process's life, not what it uses now).
 */
function programsOf(top: string) {
  return top
    .split('\n')
    .slice(1)
    .flatMap((row) => {
      const [, rss, command] = /^\s*\d+\s+(\d+)\s+(.+)$/.exec(row) ?? []
      return command
        ? [
            {
              command:
                command.length > COMMAND_MAX
                  ? `${command.slice(0, COMMAND_MAX - 1)}…`
                  : command,
              memory: Number(rss) * 1024,
            },
          ]
        : []
    })
}

/**
 * What a part's agent tells of it, only over a connection the host already
 * has: a look never wakes it, and the agent doesn't count it as use. An agent too old to
 * have the tool, or not answering, tells nothing.
 */
export async function agentInfo(
  client: Promise<Client> | undefined,
): Promise<ComputerInfo> {
  if (!client) {
    return {}
  }
  try {
    const result = (await (
      await client
    ).callTool(
      { name: INFO_TOOL, arguments: {} },
      { timeout: INFO_MAX_MS },
    )) as CallToolResult
    const [block] = result.content
    return !result.isError && block?.type === 'text'
      ? (JSON.parse(block.text) as ComputerInfo)
      : {}
  } catch {
    return {}
  }
}
