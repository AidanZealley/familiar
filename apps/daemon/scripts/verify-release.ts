import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, resolve } from 'node:path'
import { runNpm } from '../src/cli/npm.ts'

/** A 1×1 PNG, as base64. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// Install outside the workspace so missing dependencies and assets cannot
// accidentally resolve from the developer's checkout.
const temporary = await mkdtemp(resolve(tmpdir(), 'familiar-release-'))
const prefix = resolve(temporary, 'install with spaces & symbols')
const bin = resolve(temporary, 'bin')
await mkdir(bin)
if (process.platform === 'linux') {
  await writeFile(
    resolve(bin, 'systemctl'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$FAMILIAR_RELEASE_TEST_DIR/service-calls"
case "$2" in
  is-active) test -f "$FAMILIAR_RELEASE_TEST_DIR/running" || exit 3 ;;
  start|restart) touch "$FAMILIAR_RELEASE_TEST_DIR/running" ;;
  stop|disable) rm -f "$FAMILIAR_RELEASE_TEST_DIR/running" ;;
  enable|daemon-reload) exit 0 ;;
  *) exit 99 ;;
esac
`,
    { mode: 0o755 },
  )
  await writeFile(resolve(bin, 'loginctl'), '#!/bin/sh\necho yes\n', {
    mode: 0o755,
  })
  await writeFile(
    resolve(bin, 'tailscale'),
    `#!/bin/sh
echo '{"BackendState":"NeedsLogin"}'
`,
    { mode: 0o755 },
  )
}
const env: NodeJS.ProcessEnv = {
  ...process.env,
  FAMILIAR_DATA_DIR: resolve(temporary, 'data'),
  FAMILIAR_HOST: '127.0.0.1',
  FAMILIAR_NAME: 'Release test',
  NODE_PATH: '',
  FAMILIAR_RELEASE_TEST_DIR: temporary,
  PATH: `${bin}${delimiter}${process.env.PATH}`,
  XDG_CONFIG_HOME: resolve(temporary, 'config'),
}

try {
  runNpm(
    [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--omit=optional',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      resolve(import.meta.dirname, '../dist/familiar.tgz'),
    ],
    { cwd: temporary, env, stdio: 'inherit' },
  )
  const installed = resolve(
    prefix,
    process.platform === 'win32'
      ? 'node_modules/familiar'
      : 'lib/node_modules/familiar',
  )
  const executable =
    process.platform === 'win32'
      ? process.execPath
      : resolve(prefix, 'bin/familiar')
  const entryArgs =
    process.platform === 'win32' ? [resolve(installed, 'familiar.js')] : []
  assert(
    existsSync(
      resolve(
        prefix,
        process.platform === 'win32' ? 'familiar.cmd' : 'bin/familiar',
      ),
    ),
  )
  assert.match(
    execFileSync(executable, [...entryArgs, '--help'], {
      cwd: temporary,
      env,
      encoding: 'utf8',
    }),
    /Usage: familiar/,
  )
  assert.equal(
    existsSync(env.FAMILIAR_DATA_DIR!),
    false,
    'Help must not create storage',
  )

  // Sign-in reaches Pi's bundled ChatGPT flow, which an invalid installation ID
  // stops before it opens a callback server or sends any request.
  await mkdir(env.FAMILIAR_DATA_DIR!, { recursive: true })
  if (process.platform === 'linux') {
    const deviceId = resolve(env.FAMILIAR_DATA_DIR!, 'device-id')
    await writeFile(deviceId, 'invalid-test-id')
    const signIn = spawnSync(executable, ['sign-in'], {
      cwd: temporary,
      env,
      input: '',
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.equal(signIn.status, 1)
    assert.match(signIn.stderr, /requires a device ID/)
    await rm(deviceId)
  }

  await writeFile(
    resolve(env.FAMILIAR_DATA_DIR!, 'settings.json'),
    JSON.stringify({ name: 'Release test' }),
  )
  const run = (args: string[]) =>
    execFileSync(executable, [...entryArgs, ...args], {
      cwd: temporary,
      env,
      encoding: 'utf8',
    })
  const unit = resolve(env.XDG_CONFIG_HOME!, 'systemd/user/familiar.service')

  const InstalledPiscina: typeof import('piscina').default = createRequire(
    resolve(installed, 'package.json'),
  )('piscina')
  const pages = new InstalledPiscina({
    filename: resolve(installed, 'page-worker.js'),
    minThreads: 0,
    maxThreads: 1,
  })
  try {
    const page = await pages.run({
      html: '<main><h1>Release test</h1><a href="/more">Read more</a></main>',
      url: 'https://example.com/',
    })
    assert.match(page, /# Release test/)
    assert.match(page, /\[Read more\]\(https:\/\/example.com\/more\)/)
  } finally {
    await pages.destroy()
  }

  // Starting a sandbox also loads its worker and QuickJS WASM from the install.
  const sandboxCheck = resolve(installed, 'verify-codemode.mjs')
  await writeFile(
    sandboxCheck,
    `import { CodemodeSandbox } from '@earendil-works/pi-codemode'
const sandbox = new CodemodeSandbox()
try {
  const result = await sandbox.execute('return 6 * 7')
  if (!result.ok) throw new Error(result.error.message)
  console.log(result.value)
} finally {
  await sandbox.close()
}`,
  )
  assert.equal(
    execFileSync(process.execPath, [sandboxCheck], {
      cwd: temporary,
      env,
      encoding: 'utf8',
      timeout: 10000,
    }).trim(),
    '42',
  )

  // Photon's worker and WebAssembly load from the install. The daemon would
  // fall back to its own thread if the worker couldn't start, so it's
  // started here directly.
  const photonCheck = resolve(installed, 'verify-photon.mjs')
  await writeFile(
    photonCheck,
    `import { Worker } from 'node:worker_threads'
const worker = new Worker(new URL('./node-worker.js', import.meta.url))
const bytes = Uint8Array.from(atob('${PIXEL}'), (char) => char.charCodeAt(0))
worker.postMessage({
  id: 0,
  bytes,
  mimeType: 'image/png',
  limits: { maxWidth: 1568, maxHeight: 1568, maxBytes: 1500000 },
})
worker.once('message', (reply) => {
  console.log(reply.result?.mimeType ?? reply.error)
  void worker.terminate()
})`,
  )
  assert.equal(
    execFileSync(process.execPath, [photonCheck], {
      cwd: temporary,
      env,
      encoding: 'utf8',
      timeout: 10000,
    }).trim(),
    'image/png',
  )

  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const address = reservation.address()
  assert(address && typeof address !== 'string')
  const port = address.port
  await new Promise<void>((done) => reservation.close(() => done()))
  let snapshot: string
  let storedImage: string
  const child = spawn(executable, [...entryArgs, 'serve'], {
    cwd: temporary,
    env: { ...env, FAMILIAR_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  child.stderr.pipe(process.stderr)
  try {
    const [output] = await once(child.stdout, 'data', {
      signal: AbortSignal.timeout(15000),
    })
    assert.match(
      String(output),
      new RegExp(`Release test on http://127.0.0.1:${port}`),
    )
    // Only Linux has fake OS commands here; other hosts run portable checks only.
    if (process.platform === 'linux') {
      env.FAMILIAR_PORT = String(port)
      assert.match(run([]), /Installed and started/)
      assert.match(run([]), /Settings are already saved/)
      const serviceCalls = await readFile(
        resolve(temporary, 'service-calls'),
        'utf8',
      )
      assert.equal(
        serviceCalls.match(/--user restart familiar/g)?.length,
        1,
        'Repeat setup must not restart the daemon',
      )
      assert(
        (await readFile(unit, 'utf8')).includes(`${installed}/familiar.js`),
      )

      assert.match(run(['status']), /Name: Release test/)
      assert.match(run(['rename', 'Scout']), /Renamed Release test to Scout/)
      assert.match(run(['status']), /Name: Scout/)
      assert.equal(
        JSON.parse(
          await readFile(
            resolve(env.FAMILIAR_DATA_DIR!, 'settings.json'),
            'utf8',
          ),
        ).name,
        'Scout',
      )
    }
    const url = `http://127.0.0.1:${port}`
    const page = await fetch(url, { signal: AbortSignal.timeout(5000) })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /<html/)
    const asset = html.match(/src="([^"]+\.js)"/)?.[1]
    assert(asset, 'The web UI must reference its built JavaScript')
    const script = await fetch(new URL(asset, url), {
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type') ?? '', /javascript/)
    assert.equal(
      (
        await fetch(`${url}/api/connections`, {
          signal: AbortSignal.timeout(5000),
        })
      ).status,
      200,
    )

    // An image uploads, prepared by Photon, and loads back.
    const api = async (path: string, init?: RequestInit) => {
      const response = await fetch(`${url}/api${path}`, {
        ...init,
        signal: AbortSignal.timeout(10000),
      })
      assert(response.ok, `${path}: ${response.status}`)
      return response
    }
    const [familiar] = (await (await api('/familiars')).json()) as {
      id: number
    }[]
    const { room } = (await (
      await api(`/familiars/${familiar.id}/dm`, { method: 'POST' })
    ).json()) as { room: number }
    const image = (await (
      await api(`/rooms/${room}/images`, {
        method: 'POST',
        body: Buffer.from(PIXEL, 'base64'),
      })
    ).json()) as { id: string; mimeType: string }
    assert.equal(image.mimeType, 'image/png')
    const stored = await api(`/rooms/${room}/images/${image.id}`)
    assert.equal(stored.headers.get('content-type'), 'image/png')

    // Taken while Familiar runs, and restored below as on another machine.
    storedImage = `/rooms/${room}/images/${image.id}`
    snapshot = run(['snapshot']).match(/^Saved (.+\.snapshot) \(/m)?.[1] ?? ''
    assert(existsSync(snapshot), 'The snapshot must be where it says')
  } finally {
    child.kill('SIGTERM')
    const forceStop = setTimeout(() => child.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(forceStop)
  }
  if (process.platform === 'linux') {
    assert.match(run(['uninstall']), /Your data remains/)
    assert.equal(existsSync(unit), false)
    assert.equal(
      existsSync(resolve(env.FAMILIAR_DATA_DIR!, 'familiar.sqlite')),
      true,
    )
  }

  // The snapshot brings everything to an empty data folder.
  env.FAMILIAR_DATA_DIR = resolve(temporary, 'restored')
  assert.match(run(['restore', snapshot, '--yes']), /Restored/)
  const restored = spawn(executable, [...entryArgs, 'serve'], {
    cwd: temporary,
    env: { ...env, FAMILIAR_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const restoredExit = once(restored, 'exit')
  try {
    await once(restored.stdout, 'data', { signal: AbortSignal.timeout(15000) })
    const image = await fetch(`http://127.0.0.1:${port}/api${storedImage}`, {
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(image.headers.get('content-type'), 'image/png')
  } finally {
    restored.kill('SIGKILL')
    await restoredExit
  }
  console.log(
    `Release verified on ${process.platform}: installed CLI, web assets, SQLite, HTML worker, image uploads, and a snapshot restored elsewhere. ${process.platform === 'linux' ? 'Bundled sign-in and fake-service lifecycle checks also passed.' : 'Native service lifecycle remains a separate check.'}`,
  )
} finally {
  await rm(temporary, { recursive: true, force: true })
}
