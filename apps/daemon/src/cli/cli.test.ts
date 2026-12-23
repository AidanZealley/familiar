import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DATA_FILES } from '../data-files.ts'
import {
  createSnapshot,
  prepareRestore,
  readSnapshot,
} from '../snapshots/index.ts'

const cli = join(import.meta.dirname, '../cli.ts')

test('help and invalid commands do not create private storage', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'familiar-cli-'))
  const data = join(temporary, 'private')
  const env: NodeJS.ProcessEnv = { ...process.env, FAMILIAR_DATA_DIR: data }
  try {
    expect(
      execFileSync(process.execPath, [cli, '--help'], {
        env,
        encoding: 'utf8',
      }),
    ).toContain('Usage: familiar')
    expect(() =>
      execFileSync(process.execPath, [cli, 'unknown'], { env, stdio: 'pipe' }),
    ).toThrow()
    expect(() =>
      execFileSync(process.execPath, [cli, 'status', 'extra'], {
        env,
        stdio: 'pipe',
      }),
    ).toThrow()
    expect(() =>
      execFileSync(process.execPath, [cli, 'rename', 'one', 'two'], {
        env,
        stdio: 'pipe',
      }),
    ).toThrow()
    expect(existsSync(data)).toBe(false)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})

/** Serves `dataDir` until it says it's `name`, for `work`, given its URL. */
async function serving(
  dataDir: string,
  name: string,
  work: (url: string) => Promise<void>,
) {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const address = reservation.address()
  if (!address || typeof address === 'string') {
    throw new Error('No test port')
  }
  const { port } = address
  await new Promise<void>((resolve) => reservation.close(() => resolve()))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAMILIAR_DATA_DIR: dataDir,
    FAMILIAR_HOST: '127.0.0.1',
    FAMILIAR_PORT: String(port),
  }
  delete env.FAMILIAR_NAME
  const child = spawn(process.execPath, [cli, 'serve'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  let output = ''
  child.stderr.on('data', (chunk) => {
    output += chunk
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`CLI did not start: ${output}`)),
        15000,
      )
      child.stdout.on('data', (chunk) => {
        output += chunk
        if (output.includes(`${name} on http://127.0.0.1:${port}`)) {
          clearTimeout(timer)
          resolve()
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(new Error(`CLI exited before startup: ${output}`))
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    await work(`http://127.0.0.1:${port}`)
  } finally {
    child.kill('SIGTERM')
    await exited
  }
}

test('serve starts with saved settings and isolated SQLite storage', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'familiar-cli-'))
  try {
    writeFileSync(
      join(temporary, 'settings.json'),
      JSON.stringify({ name: 'CLI test' }),
    )
    await serving(temporary, 'CLI test', async (url) => {
      expect(existsSync(join(temporary, 'familiar.sqlite'))).toBe(true)
      // A read-only request checks that the HTTP listener belongs to this daemon.
      const response = await fetch(`${url}/api/connections`)
      expect(response.ok).toBe(true)
      // Everything it makes is known, so a snapshot can't quietly miss it.
      const known = Object.keys(DATA_FILES)
      expect(
        readdirSync(temporary).filter(
          (file) => !known.some((name) => file.startsWith(name)),
        ),
      ).toEqual([])
    })
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}, 20000)

test('serve finishes a restore that was cut off before it reads anything', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'familiar-cli-'))
  const settings = join(temporary, 'settings.json')
  try {
    writeFileSync(settings, JSON.stringify({ name: 'Willow' }))
    await serving(temporary, 'Willow', async (url) => {
      const saved = await fetch(`${url}/api/providers/anthropic/key`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'sk-ant-test' }),
      })
      expect(saved.ok).toBe(true)
      const path = createSnapshot(temporary, 'manual')
      expect(readSnapshot(path).familiars).toMatchObject([{ name: 'Willow' }])
      prepareRestore(temporary, path)
    })
    writeFileSync(settings, JSON.stringify({ name: 'Wren' }))
    rmSync(join(temporary, 'vault.key'))
    // As a crash just after deciding leaves it.
    renameSync(join(temporary, 'restoring.tmp'), join(temporary, 'restoring'))

    await serving(temporary, 'Willow', async (url) => {
      const familiars = await fetch(`${url}/api/familiars`)
      expect(await familiars.json()).toMatchObject([{ name: 'Willow' }])
      expect(existsSync(join(temporary, 'restoring'))).toBe(false)
      expect(existsSync(join(temporary, 'vault.key'))).toBe(true)
    })
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}, 40000)
