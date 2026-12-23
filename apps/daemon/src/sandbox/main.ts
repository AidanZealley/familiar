// The sandbox seeds an empty data directory, then
// runs the real daemon over it. Only modules that read no configuration
// are imported statically, so the environment is set before `config` is read.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openDataDir } from '../open-data-dir.ts'
import { DAEMON_PORT, DATABASE, SANDBOX_DIR } from './sandbox.ts'

process.env.FAMILIAR_DATA_DIR = SANDBOX_DIR
process.env.FAMILIAR_PORT = String(DAEMON_PORT)
process.env.FAMILIAR_HOST = '127.0.0.1'

if (!existsSync(join(SANDBOX_DIR, DATABASE))) {
  await (await import('./seed.ts')).seed(SANDBOX_DIR)
}
openDataDir(SANDBOX_DIR)
await (await import('../daemon.ts')).serve()
console.log(`Sandbox data in ${SANDBOX_DIR}`)
console.log('Sandbox UI: Vite on port 5175, as it prints.')
