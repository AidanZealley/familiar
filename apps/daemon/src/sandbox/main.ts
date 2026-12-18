// The sandbox: seeds an empty data directory, starts the mock home, then
// runs the real daemon over it. Only modules that read no configuration
// are imported statically, so the environment is set before `config` is read.
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import {
  DAEMON_PORT,
  DATABASE,
  HOME_FILE,
  HOME_PORT,
  SANDBOX_DIR,
} from './sandbox.ts'

process.env.FAMILIAR_DATA_DIR = SANDBOX_DIR
process.env.FAMILIAR_PORT = String(DAEMON_PORT)
process.env.FAMILIAR_HOST = '127.0.0.1'

if (!existsSync(join(SANDBOX_DIR, DATABASE))) {
  await (await import('./seed.ts')).seed(SANDBOX_DIR)
}
const daemon = `http://127.0.0.1:${DAEMON_PORT}`
const home = (await import('./home.ts')).serveHome({
  file: join(SANDBOX_DIR, HOME_FILE),
  port: HOME_PORT,
  daemon,
})
await (await import('../daemon.ts')).serve()
// What changed while the daemon was down, and a new seed's first messages.
void home.catchUp()

// Docker's bridges aren't reachable from other devices.
const addresses = Object.entries(networkInterfaces())
  .filter(([name]) => !/^(docker|br-|veth)/.test(name))
  .flatMap(([, addresses]) => addresses ?? [])
  .filter((address) => address.family === 'IPv4' && !address.internal)
  .map((address) => address.address)
console.log(`Sandbox data in ${SANDBOX_DIR}`)
console.log(
  `Sandbox home: ${['localhost', ...addresses].map((host) => `http://${host}:${HOME_PORT}`).join('  ')}`,
)
console.log('Sandbox UI: Vite on port 5175, as it prints.')
