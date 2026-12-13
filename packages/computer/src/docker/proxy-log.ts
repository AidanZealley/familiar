import { appendFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Where the proxy keeps its log in its container: a volume only it mounts,
 * so no computer can read or change it, kept when the proxy is made again.
 */
export const PROXY_LOG_DIR = '/var/log/familiar-proxy'

const DAY_MS = 24 * 60 * 60_000
/** How many days of the log are kept. */
const KEEP_DAYS = 30

/**
 * A connection a computer asked the proxy for. `open` is written before
 * it's tried, so one that outlives the proxy still shows where it went;
 * `close` carries the `open` line's time as `opened`.
 */
export type ProxyLogEntry = {
  time: string
  host: string
  port: number
} & (
  | { event: 'open' }
  | {
      event: 'close'
      opened: string
      /** Bytes sent to the site, and received from it, TLS included. */
      up: number
      down: number
      /** Why it failed or was refused, if it was. */
      error?: string
    }
)

export type ProxyLog = (entry: ProxyLogEntry) => void

/**
 * A log in `dir`, one JSON object a line and one file a UTC day. Old files
 * go by age, never size, so a computer can't push out what it did by making
 * many connections. Throws if it can't write.
 */
export function proxyLog(dir: string): ProxyLog {
  /** The day whose older files have been removed. */
  let pruned: string | undefined
  return (entry) => {
    const today = entry.time.slice(0, 10)
    if (today !== pruned) {
      const oldest = new Date(Date.parse(today) - (KEEP_DAYS - 1) * DAY_MS)
        .toISOString()
        .slice(0, 10)
      for (const file of readdirSync(dir)) {
        if (file.endsWith('.jsonl') && file.slice(0, 10) < oldest) {
          rmSync(join(dir, file))
        }
      }
      pruned = today
    }
    appendFileSync(join(dir, `${today}.jsonl`), `${JSON.stringify(entry)}\n`)
  }
}
