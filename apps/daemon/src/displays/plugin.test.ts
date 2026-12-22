import { MemoryStorage } from '@earendil-works/pi-durable'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { definePlugin, type Workspace } from '@familiar-ai/core'
import { scriptedModels } from '@familiar-ai/core/models/scripted'
import { expect, onTestFinished, test } from 'vitest'
import { openDaemonWorkspace } from '../workspace.ts'
import { openDisplays } from './displays.ts'
import { DISPLAYS, displaysPlugin, SHOW_ON_DISPLAY } from './plugin.ts'

test('a Familiar changes a display by name, and is told why when it cannot', async () => {
  const displays = openDisplays()
  let args: Record<string, string> = {}
  let told: { text: string; failed: boolean } | undefined
  let isOpen!: (workspace: Workspace) => void
  const opened = new Promise<Workspace>((resolve) => (isOpen = resolve))
  const { workspace, familiar } = await openDaemonWorkspace(
    {
      storage: new MemoryStorage(),
      models: scriptedModels((request) => {
        if (request.type === 'message') {
          return fauxAssistantMessage(fauxToolCall(SHOW_ON_DISPLAY, args), {
            stopReason: 'toolUse',
          })
        }
        if (request.type === 'tool-result') {
          told = { text: request.output, failed: request.isError }
        }
        return fauxAssistantMessage('Done.')
      }),
      chatModel: { provider: 'faux', modelId: 'faux-1' },
      timeZone: 'UTC',
      plugins: [
        displaysPlugin(displays, opened),
        definePlugin({ name: 'computer', title: 'Computer', tools: [] }),
      ],
      defaultCapabilities: { plugins: [DISPLAYS] },
    },
    'Familiar',
  )
  isOpen(workspace)
  onTestFinished(() => workspace.dismiss())
  const dm = (await workspace.rooms.get(
    await workspace.rooms.dm(familiar, 'owner'),
  ))!
  let turns = 0
  const show = async (display: string, what: string) => {
    args = { display, show: what }
    await dm.replies(
      await dm.post({
        author: { id: 'owner', name: 'Aidan' },
        text: 'Go',
        requestId: `r${++turns}`,
      }),
    )
    return told!
  }
  const view = () => displays.list().displays[0]!.view
  const on = (computer: 'desktop' | 'browser' | null) => ({
    kind: 'familiar',
    familiar,
    computer,
  })

  expect((await show('TV', 'chat')).text).toContain('There are no displays')

  displays.save('tv', { name: 'Kitchen TV', location: 'Kitchen' })
  const unknown = await show('Lounge TV', 'chat')
  expect(unknown.failed).toBe(true)
  expect(unknown.text).toContain('- Kitchen TV, in Kitchen')

  const off = await show('Kitchen TV', 'chat')
  expect(off).toMatchObject({
    failed: true,
    text: expect.stringContaining('disconnected'),
  })
  expect(view()).toEqual({ kind: 'home' })

  displays.watch('tv', () => {})
  expect(await show('kitchen tv', 'chat')).toEqual({
    text: 'Kitchen TV now shows you and your latest message.',
    failed: false,
  })
  expect(view()).toEqual(on(null))

  const none = await show('Kitchen TV', 'browser')
  expect(none.failed).toBe(true)
  expect(none.text).toContain("You don't have a computer")
  expect(view()).toEqual(on(null))

  await workspace.familiars
    .get(familiar)!
    .setCapabilities({ plugins: [DISPLAYS, 'computer'] })
  await show('Kitchen TV', 'browser')
  expect(view()).toEqual(on('browser'))
  await show('Kitchen TV', 'computer')
  expect(view()).toEqual(on('desktop'))
  await show('Kitchen TV', 'home')
  expect(view()).toEqual({ kind: 'home' })
})
