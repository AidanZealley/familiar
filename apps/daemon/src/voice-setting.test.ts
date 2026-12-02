import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fileVoiceSettings } from './voice-setting.ts'

test('a setting saved in the first shape reads as the current one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-'))
  const path = join(dir, 'voice.json')
  writeFileSync(
    path,
    JSON.stringify({ kind: 'server', url: 'http://box:4330', token: 't' }),
  )
  const settings = fileVoiceSettings(path, join(dir, 'vault.key'), undefined)
  expect(settings.get()).toEqual({
    setting: {
      on: true,
      service: 'server',
      server: { url: 'http://box:4330', token: 't' },
    },
    fixed: false,
  })
})

test('the environment fixes the setting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-'))
  const settings = fileVoiceSettings(join(dir, 'voice.json'), join(dir, 'k'), {
    on: true,
    service: 'server',
    server: { url: 'http://127.0.0.1:4330' },
  })
  expect(settings.get().fixed).toBe(true)
})
