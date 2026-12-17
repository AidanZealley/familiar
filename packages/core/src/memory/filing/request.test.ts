import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { expect, test, vi } from 'vitest'
import { scriptedModels } from '../../models/scripted.ts'
import { fakeClock, testHost, TEST_ZONE, timeAt } from '../../testing.ts'

test("with nothing to watch, filing's request is byte for byte the one before monitors", async () => {
  const clock = fakeClock(timeAt('2026-03-06 09:00'))
  let filing: TranscriptContext | undefined
  const host = await testHost({
    timeZone: TEST_ZONE,
    now: clock.now,
    setTimer: clock.setTimer,
    models: scriptedModels((request) => {
      if (request.type === 'memory' && request.call === 'file') {
        filing ??= request.context
        return fauxAssistantMessage([fauxToolCall('file', {})], {
          stopReason: 'toolUse',
        })
      }
      return fauxAssistantMessage('Noted.')
    }),
  })
  await host.say('The dehumidifier tank was full all night again.')
  clock.advanceTo(timeAt('2026-03-07 04:00'))
  await vi.waitFor(() => expect(filing).toBeDefined())
  // Made on the commit before monitors (c85271a).
  await expect(JSON.stringify(filing, null, 1)).toMatchFileSnapshot(
    './filing-request.snap',
  )
})
