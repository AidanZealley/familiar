import type { TranscriptContext } from '@earendil-works/pi-ai'
import { expect, test, vi } from 'vitest'
import { fauxAssistantMessage } from '../../models/faux.ts'
import { keepNothing, scriptedModels } from '../../models/scripted.ts'
import {
  fakeClock,
  homeWebhook,
  offeredTools,
  testHost,
  TEST_ZONE,
  timeAt,
} from '../../testing.ts'

test('memory filing has only its own tool even when the Familiar can set up monitors', async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  let filing: TranscriptContext | undefined
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    models: scriptedModels((request) => {
      if (request.type === 'memory') {
        if (request.call === 'file') {
          filing ??= request.context
        }
        return keepNothing(request.call)
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  const home = await homeWebhook(host, host.familiar().id)
  await home.send({ tank: 'full' })
  await host.say('The dehumidifier tank was full all night again.')
  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await vi.waitFor(() => expect(filing).toBeDefined())
  expect(offeredTools(filing!)).toEqual(['file'])
  expect(JSON.stringify(filing)).not.toContain('monitors__watch')
})
