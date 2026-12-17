import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * The sandbox: the real daemon on a real model, over seeded data that
 * persists until `pnpm sandbox:reset`. Its own directory, never the
 * installation's, and ports that clash with neither it nor the demo.
 */
export const SANDBOX_DIR =
  process.env.FAMILIAR_SANDBOX_DIR ??
  join(homedir(), '.local/share/familiar-sandbox')

/** The daemon, reached through Vite on 5175 as the demo is on 5174. */
export const DAEMON_PORT = 4319
/** The mock home: its MCP endpoint and Aidan's page for changing it. */
export const HOME_PORT = 4320

/** The workspace's store; the seed writes it when it's missing. */
export const DATABASE = 'familiar.sqlite'
/** The mock home's entity states, which only the home writes. */
export const HOME_FILE = 'home.json'
