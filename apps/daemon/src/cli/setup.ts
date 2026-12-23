import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { ensureDataDir, resolvePaths } from '../paths.ts'
import { withMaintenanceLock } from './maintenance.ts'
import { openService, waitForService } from './service/index.ts'
import { readSettings, saveSettings } from '../settings.ts'
import { publish } from './tailnet.ts'

export async function setup() {
  const paths = resolvePaths()
  const service = openService(paths)
  if (process.env.FAMILIAR_HOST && process.env.FAMILIAR_HOST !== '127.0.0.1') {
    throw new Error(
      'Setup requires FAMILIAR_HOST=127.0.0.1. Remote access uses Tailscale.',
    )
  }
  let settings = readSettings(paths.dataDir)
  let { name } = settings
  if (!existsSync(resolve(paths.dataDir, 'settings.json'))) {
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    try {
      name =
        (
          await terminal.question(`Assistant name [${settings.name}]: `)
        ).trim() || settings.name
    } finally {
      terminal.close()
    }
  }
  ensureDataDir(paths.dataDir)
  const changed = await withMaintenanceLock(paths.dataDir, () => {
    // Read again: a restore may have replaced them while this asked.
    settings = readSettings(paths.dataDir)
    return saveSettings(paths.dataDir, {
      ...settings.explicit,
      name: settings.explicit.name ?? name,
    })
  })
  console.log(changed ? 'Saved settings.' : 'Settings are already saved.')
  service.install(changed)
  await waitForService(settings.port)
  console.log(`Open Familiar: http://127.0.0.1:${settings.port}`)
  const url = publish(settings.port)
  if (url) {
    console.log(`On your tailnet: ${url}`)
  }
}
