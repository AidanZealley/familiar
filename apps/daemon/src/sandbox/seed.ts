import { cpSync, existsSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { openDemo } from '../demo/demo.ts'
import { HOME_WEBHOOK } from '../monitors-eval/home.ts'
import { ensureDataDir, resolvePaths } from '../paths.ts'
import { saveSettings } from '../settings.ts'
import { webPlugin } from '../web/plugin.ts'
import { DATABASE, HOME_PORT, PLAY_WEBHOOKS } from './sandbox.ts'

/**
 * Fills `dir` with the demo's household, played by its scripted models,
 * then fitted to the real daemon: every Familiar on the default model with
 * web tools, the mock home and its webhook, and those the page sends to. Written under
 * another name and renamed when done, so a seed cut short is never served.
 */
export async function seed(dir: string) {
  ensureDataDir(dir)
  const seeding = join(dir, `${DATABASE}.seeding`)
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(seeding + suffix, { force: true })
  }
  console.log('Seeding the sandbox…')
  const workspace = await openDemo({
    storage: await openNodeSqliteStorage(seeding),
    plugins: [webPlugin],
    live: false,
  })
  let first: string
  try {
    const familiars = await workspace.familiars.list()
    first = familiars[0]!.name
    await workspace.mcp.add({
      name: 'home',
      transport: {
        type: 'http',
        url: `http://127.0.0.1:${HOME_PORT}/mcp`,
        auth: { type: 'none' },
      },
    })
    const tools = { plugins: [webPlugin.name], mcp: ['home'] }
    await workspace.setDefaultCapabilities(tools)
    for (const { id } of familiars) {
      await workspace.familiars.update(id, { chatModel: null })
      await workspace.familiars.get(id)!.setCapabilities(tools)
    }
    // The demo's pretend services, which only its own fetch can reach.
    for (const connection of await workspace.connections.list()) {
      if (connection.kind === 'mcp' && connection.name !== 'home') {
        await workspace.mcp.remove(connection.name)
      }
    }
    const { webhooks, receive } = workspace.monitors
    for (const name of [HOME_WEBHOOK, ...Object.keys(PLAY_WEBHOOKS)]) {
      const webhook = await webhooks.add({ name })
      for (const { id } of familiars) {
        await webhooks.use(webhook.id, id, true)
      }
      // One message each, so Familiars know what they send.
      const [message] = Object.values(PLAY_WEBHOOKS[name] ?? {})
      if (message) {
        await receive(webhook.token, { kind: 'value', value: message })
      }
    }
  } finally {
    await workspace.dismiss()
  }
  renameSync(seeding, join(dir, DATABASE))
  // The daemon names its first Familiar from settings on every start.
  saveSettings(dir, { name: first })
  copyPortraits(join(dir, 'avatars'))
  console.log('Seeded.')
}

/**
 * The installation's portraits, which the story's Familiars name. Only
 * read, as the demo reads them; the sandbox keeps its own copies.
 */
function copyPortraits(to: string) {
  const { FAMILIAR_DATA_DIR: _sandbox, ...env } = process.env
  const from = resolvePaths({ env }).avatarsDir
  if (!existsSync(from)) {
    console.log(`No portraits in ${from}, so the Familiars show none.`)
  } else if (!existsSync(to)) {
    cpSync(from, to, { recursive: true })
  }
}
