import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computer } from '@familiar-ai/computer'
import { dockerHost } from '@familiar-ai/computer/docker'
import { openDisplays } from '../displays/displays.ts'
import { exportsIn, fileStoreIn, keptFiles } from '../kept-files.ts'
import { resolvePaths } from '../paths.ts'
import { openPush } from '../push.ts'
import { serveWorkspace } from '../serve.ts'
import { openDemo } from './demo.ts'
import { environmentVoice, memoryVoiceSettings } from '../voice-setting.ts'
import { demoVoiceRooms } from './voice-rooms.ts'
import { demoTrouble } from './trouble.ts'

// Keys and subscriptions last only until the demo restarts.
const push = openPush({ contact: 'mailto:familiar@example.com' })
let maxComputers = 10
// Kept only until the demo restarts, like its keys.
const computerLimit = {
  get: () => maxComputers,
  set: (value: number) => {
    maxComputers = value
  },
}
// Real computers where Docker is installed, under this checkout's own host ID
// so the installation's and other checkouts' demos' are left alone. No
// Familiar has one when the demo starts, so starting it removes any an
// earlier run left.
const checkout = createHash('sha256')
  .update(import.meta.dirname)
  .digest('hex')
const computers = dockerHost({
  hostId: `demo-${checkout.slice(0, 8)}`,
  maxComputers: computerLimit.get,
})
const data = mkdtempSync(join(tmpdir(), 'familiar-demo-'))
const files = fileStoreIn(keptFiles(join(data, 'files'), { days: 30 }))
const displays = openDisplays()
const workspace = await openDemo({
  notify: async (notification) => {
    console.log('Notification:', JSON.stringify(notification))
    await push.notify(notification)
  },
  plugins: [
    computer({
      host: computers,
      exports: exportsIn(keptFiles(join(data, 'exports'), { days: 1 })),
      files,
    }),
  ],
  files,
  displays,
})
// `apps/web/vite.config.ts` looks for the daemon on the same port.
const { PORT, FAMILIAR_DEMO_PORT } = process.env
serveWorkspace(workspace, {
  host: '127.0.0.1',
  port: Number(FAMILIAR_DEMO_PORT ?? (PORT ? Number(PORT) + 1 : 4318)),
  owner: 'demo',
  label: 'Familiar demo',
  // Only read, so the demo shows the owner's portraits without touching their data.
  avatarsDir: resolvePaths().avatarsDir,
  push: push.host,
  computerLimit,
  computers,
  displays,
  voiceRooms: demoVoiceRooms(),
  // Real, where the environment names a service.
  voice: memoryVoiceSettings(environmentVoice()),
  middleware: demoTrouble(),
})
