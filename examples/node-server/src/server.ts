import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { computer } from '@familiar-ai/computer'
import { dockerHost } from '@familiar-ai/computer/docker'
import { openWorkspace } from '@familiar-ai/core'
import { createHttpApi } from '@familiar-ai/core/http'
import { createModels } from '@familiar-ai/core/models'
import { openrouterProvider } from '@familiar-ai/core/models/openrouter'
import { fileSecretStore, lockDataDir } from '@familiar-ai/core/node'
import { serve, upgradeWebSocket } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { WebSocketServer } from 'ws'
import { allow } from './access.ts'
import { authenticate, authRoutes } from './auth.ts'
import { config } from './config.ts'
import { github } from './plugins/github.ts'

// Everything Familiar keeps: its storage, and secrets the owner sets.
const data = (name: string) => resolve(config.dataDir, name)
mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
lockDataDir(data('familiar.lock'))

// Pi reads OPENROUTER_API_KEY from the environment.
const models = createModels()
models.setProvider(openrouterProvider())
const model = { provider: 'openrouter', modelId: 'anthropic/claude-sonnet-5.5' }

const workspace = await openWorkspace({
  storage: await openNodeSqliteStorage(data('familiar.sqlite')),
  models,
  chatModel: model,
  modelChoices: [{ model, thinkingLevel: 'medium' }],
  timeZone: config.timeZone,
  // A computer of its own in Docker, for each Familiar that turns it on.
  plugins: [github, computer({ host: dockerHost() })],
  secrets: fileSecretStore(data('secrets.json'), data('vault.key')),
  // No `fetch`: on Node, tools get one that refuses private addresses.
  notify: async (notification) => console.log('Notification:', notification),
  // Code mode's scripts, each in a worker thread.
  codemodeSandbox: new CodemodeSandbox(),
})
// One Familiar, made on the first run; the owner talks to it in their DM.
if (!(await workspace.familiars.list()).length) {
  await workspace.familiars.create({
    name: config.name,
    // Each Familiar opts in to the plugins it uses.
    capabilities: { plugins: [github.name, 'computer'] },
  })
}

// This UI can't answer approvals, so the computer's tools run unattended:
// its browser and shell can submit forms, post, upload and download on
// public sites without asking. Isolation only protects this machine.
const connection = { kind: 'plugin', name: 'computer' } as const
const info = (await workspace.connections.list()).find(
  (item) => item.kind === connection.kind && item.name === connection.name,
)
for (const tool of info?.tools ?? []) {
  if (tool.askBeforeRunning) {
    await workspace.connections.updateToolSettings(connection, tool.name, {
      askBeforeRunning: false,
    })
  }
}

const app = new Hono()
  // The session is a cookie, which browsers send to this server from any
  // site, so refuse cross-site requests before anything reads them.
  .use(csrf())
  .route('/auth', authRoutes)
  .route(
    '/api',
    createHttpApi(workspace, { authenticate, allow, upgradeWebSocket }),
  )
  // The built UI; in development, Vite serves it instead.
  .use(serveStatic({ root: 'dist/web' }))

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    // For plugins' WebSocket routes, which `upgradeWebSocket` reaches.
    websocket: { server: new WebSocketServer({ noServer: true }) },
  },
  () => console.log(`${config.name} on http://localhost:${config.port}`),
)

const shutdown = () => {
  server.close()
  void workspace.dismiss().then(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
