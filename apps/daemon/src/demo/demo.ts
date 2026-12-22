// Scripted model, in-memory storage and a pretend login, so nothing here
// reads the installation's config or data.
import { MemoryStorage, type Storage } from '@earendil-works/pi-durable'
import {
  definePlugin,
  memorySecrets,
  type Notify,
  type FamiliarPlugin,
  type FileStore,
  type Workspace,
} from '@familiar-ai/core'
import { createNodePhotonImages } from '@familiar-ai/core/node'
import { cardsPlugin } from '../cards/plugin.ts'
import { openDisplays, type Displays } from '../displays/displays.ts'
import { displaysPlugin } from '../displays/plugin.ts'
import { WEB_RENDERING } from '../rendering.ts'
import { OWNER_ID } from '../serve.ts'
import { openDaemonWorkspace } from '../workspace.ts'
import { demoClock } from './clock.ts'
import { seedMemory } from './household/memory.ts'
import { scriptOf, seedHousehold, startOf } from './household/seed.ts'
import { household } from './household/story.ts'
import { workshopPlugin } from './household/workshop.ts'
import { createDemoModels, demoModelChoices } from './model.ts'
import { demoForecast } from './scenarios/chat.ts'
import { fillContext } from './scenarios/compaction.ts'
import { checkDemoKey, demoFetch, demoSecret } from './scenarios/connections.ts'
import { demoMcpFetch, demoMcpStdio } from './scenarios/mcp.ts'
import { demoModel } from './scenarios/file.ts'
import { DEMO_TIME_ZONE } from './scenarios/scenario.ts'

const demoPlugin = definePlugin({
  name: 'demo',
  title: 'Demo',
  secrets: [demoSecret],
  tools: [fillContext, seedMemory, checkDemoKey, demoForecast, demoModel],
})

export type DemoOptions = {
  notify?: Notify
  /** Joining the demo's own, such as ones that reach this machine. */
  plugins?: FamiliarPlugin[]
  files?: FileStore
  /** The home's screens, for Familiars to show things on. */
  displays?: Displays
  /** Where the workspace is kept; in memory by default. */
  storage?: Storage
  /** Whether each room's `live` message is sent; see `seedHousehold`. */
  live?: boolean
}

/**
 * The demo's workspace: Rowan's household, a few days in. The clock starts
 * back when its story does, and catches up to real time as the seed plays it.
 */
export async function openDemo({
  notify,
  plugins = [],
  files,
  displays = openDisplays(),
  storage = new MemoryStorage(),
  live,
}: DemoOptions = {}) {
  const story = household(Date.now())
  const clock = demoClock(startOf(story))
  const models = createDemoModels(scriptOf(story), clock)
  // Signed in already, as an owner of a real daemon would be.
  await models.login(demoModelChoices[0].model.provider, 'oauth', {
    prompt: async () => '',
    notify: () => {},
  })
  let isOpen!: (workspace: Workspace) => void
  const opened = new Promise<Workspace>((resolve) => (isOpen = resolve))
  const { workspace, familiar } = await openDaemonWorkspace(
    {
      storage,
      models,
      chatModel: demoModelChoices[0].model,
      modelChoices: demoModelChoices,
      timeZone: DEMO_TIME_ZONE,
      now: clock.now,
      hostInstructions: WEB_RENDERING,
      // The owner signs in and out from the web UI, as on a real daemon.
      account: { provider: demoModelChoices[0].model.provider },
      notify,
      plugins: [
        demoPlugin,
        workshopPlugin,
        cardsPlugin,
        displaysPlugin(displays, opened),
        ...plugins,
      ],
      people: [{ id: OWNER_ID, name: 'demo' }],
      secrets: memorySecrets(),
      fetch: demoFetch,
      mcpFetch: demoMcpFetch,
      mcpStdio: demoMcpStdio,
      images: { processor: await createNodePhotonImages() },
      files,
    },
    story.familiars[0].name,
  )
  isOpen(workspace)
  await seedHousehold(workspace, familiar, story, clock, { live })
  return workspace
}
