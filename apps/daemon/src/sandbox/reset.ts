// Returns the sandbox to its seed: removes what the seed and the daemon
// wrote, keeping the login, settings and portraits. The next `pnpm sandbox`
// seeds again. Refuses while the sandbox runs, by taking the daemon's lock.
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { lockDataDir } from '@familiar-ai/core/node'
import { DATABASE, HOME_FILE, SANDBOX_DIR } from './sandbox.ts'

try {
  lockDataDir(join(SANDBOX_DIR, 'daemon.lock'))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
const seeded = readdirSync(SANDBOX_DIR).filter((name) =>
  name.startsWith(DATABASE),
)
for (const name of [...seeded, 'secrets.json', HOME_FILE, 'files', 'exports']) {
  rmSync(join(SANDBOX_DIR, name), { recursive: true, force: true })
}
console.log(`Reset ${SANDBOX_DIR}; the next pnpm sandbox seeds it again.`)
