import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { afterAll, beforeAll, test, type TestContext } from 'vitest'
// @ts-expect-error It has no types: this is its binary's path.
import workerdPath from 'workerd'
import { printerServer, STATUS } from './mcp-server.ts'

// What a watched live value leaves behind in workerd once nobody watches:
// nothing that would keep a deployed object awake, and billed. workerd evicts
// an object after ten seconds with nothing under way, which shows it slept.
//
// Not covered: a viewer that goes silent without closing or resetting its
// connection, such as a phone out of signal. workerd never notices one, as
// what it writes is still accepted, so a deployed object finds out only when
// Cloudflare's network gives up on it. Nor does workerd say how Cloudflare
// counts time awake, only that nothing is left to count.
const IDLE_MS = 12_000

let folder: string

const run = promisify(execFile)
const wrangler = join(import.meta.dirname, '../node_modules/.bin/wrangler')

// Bundled as Wrangler would, then run in workerd alone. The other tests'
// harness puts a proxy each side of the Worker, and neither passes on a
// viewer leaving or a server's stream opening.
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'familiar-sleep-'))
  await run(wrangler, ['deploy', '--dry-run', '--outdir', folder], {
    cwd: import.meta.dirname,
  })
})

afterAll(() => rm(folder, { recursive: true, force: true }))

/** Runs the Worker in a process of its own until the test ends; its address. */
async function serve({ onTestFinished }: TestContext) {
  const wasm = (await readdir(folder)).filter((name) => name.endsWith('.wasm'))
  const name = crypto.randomUUID()
  const config = join(folder, `${name}.capnp`)
  // SQLite needs a disk.
  const storage = join(folder, name)
  await mkdir(storage)
  await writeFile(
    config,
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "internet", network = (allow = ["private"])),
    (name = "storage", disk = (path = "${storage}", writable = true)),
    (name = "main", worker = (
      modules = [
        (name = "worker.js", esModule = embed "worker.js"),
        ${wasm.map((name) => `(name = "./${name}", wasm = embed "${name}")`).join()}
      ],
      compatibilityDate = "2026-10-23",
      durableObjectNamespaces = [
        (className = "Bot", uniqueKey = "bot", enableSql = true),
        (className = "Outbox", uniqueKey = "outbox", enableSql = true),
      ],
      durableObjectStorage = (localDisk = "storage"),
      bindings = [
        (name = "BOTS", durableObjectNamespace = "Bot"),
        (name = "OUTBOX", durableObjectNamespace = "Outbox"),
        (name = "TIME_ZONE", text = "Europe/London"),
        (name = "HEARTBEAT_MS", text = "1000"),
        (name = "SECRETS_KEY", text = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="),
      ],
    )),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", service = "main")],
);
`,
  )
  // It writes the port it chose to descriptor 3.
  const workerd = spawn(workerdPath, ['serve', config, '--control-fd=3'], {
    stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
  })
  onTestFinished(() => void workerd.kill())
  const [message] = (await once(workerd.stdio[3] as Readable, 'data')) as [
    Buffer,
  ]
  const { port } = JSON.parse(message.toString()) as { port: number }
  return new URL(`http://127.0.0.1:${port}`)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * An object whose Familiar uses a printer that may push updates, with a way
 * to open a stream of a live value as the web app does.
 */
async function withPrinter(context: TestContext, era: 'legacy' | 'modern') {
  const { expect, onTestFinished } = context
  const url = await serve(context)
  const printer = await printerServer(era)
  onTestFinished(printer.close)

  const get = async <T>(path: string) =>
    (await (await fetch(new URL(path, url))).json()) as T
  const send = async <T>(path: string, method: string, body: unknown) => {
    const response = await fetch(new URL(path, url), {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(response.ok).toBe(true)
    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  }
  /** Every timer waiting in the Worker, by its delay. */
  const timers = () => get<number[]>('/timers')
  const instance = async () =>
    (await get<{ instance: string }>('/bot/status')).instance

  const [{ id }] = await get<{ id: number }[]>('/bot/api/familiars')
  await send('/bot/api/mcp', 'POST', {
    name: 'printer',
    transport: {
      type: 'http',
      url: printer.url,
      listenForUpdates: true,
      auth: { type: 'none' },
    },
  })
  await expect
    .poll(() => get('/bot/api/connections'))
    .toContainEqual(
      expect.objectContaining({
        name: 'printer',
        status: { type: 'connected' },
        pushesUpdates: true,
      }),
    )
  await send(`/bot/api/familiars/${id}/capabilities`, 'PUT', {
    mcp: ['printer'],
  })
  const { room } = await send<{ room: number }>(
    `/bot/api/familiars/${id}/dm`,
    'POST',
    {},
  )

  /** Opens the stream on a connection of its own, which `leave` ends. */
  const watch = (source: object) => {
    const body = JSON.stringify({ sources: [{ familiar: id, source }] })
    let heard = ''
    const socket = connect(Number(url.port), url.hostname)
    socket.on('data', (chunk) => (heard += chunk.toString()))
    onTestFinished(() => void socket.destroy())
    // Reset by `vanish`.
    socket.on('error', () => {})
    socket.write(
      [
        `POST /bot/api/rooms/${room}/live/events HTTP/1.1`,
        `Host: ${url.host}`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body)}`,
        '',
        body,
      ].join('\r\n'),
    )
    return {
      heard: () => heard,
      /** Closes it, as a browser closing its page does. */
      leave: () => socket.destroy(),
      /** Cuts it off with no goodbye. */
      vanish: () => socket.resetAndDestroy(),
    }
  }

  /** Nothing is left under way, and with nothing asked of it, it sleeps. */
  const sleeps = async () => {
    await expect
      .poll(async () => ({ timers: await timers(), open: printer.open() }))
      .toEqual({ timers: [], open: [] })
    const awake = await instance()
    const reads = printer.reads()
    await sleep(IDLE_MS)
    expect(printer.reads()).toBe(reads)
    expect(printer.open()).toEqual([])
    expect(await instance()).not.toBe(awake)
  }
  return { printer, watch, timers, sleeps }
}

const TOOL = { tool: 'mcp__printer__status', args: {}, every: 2_000 }
const RESOURCE = { connection: 'printer', resource: STATUS }

test.concurrent(
  'a polled tool stops being called once its viewer leaves, and the object sleeps',
  async (context) => {
    const { expect } = context
    const { printer, watch, timers, sleeps } = await withPrinter(
      context,
      'modern',
    )
    const viewer = watch(TOOL)
    await expect.poll(viewer.heard).toContain('"state":"idle"')
    await printer.change('printing')
    await expect.poll(viewer.heard).toContain('"state":"printing"')
    // The next poll and the stream's heartbeat.
    expect((await timers()).length).toBeGreaterThan(0)

    viewer.leave()
    await sleeps()
  },
)

test.concurrent.for(['legacy', 'modern'] as const)(
  'a server that may push updates is listened to only while its resource is watched (%s)',
  async (era, context) => {
    const { expect } = context
    const { printer, watch, sleeps } = await withPrinter(context, era)
    expect(printer.open()).toEqual([])

    for (const state of ['printing', 'done']) {
      const viewer = watch(RESOURCE)
      await expect.poll(viewer.heard).toContain('"state":')
      expect(printer.open()).toEqual([
        era === 'legacy' ? 'GET' : 'subscriptions/listen',
      ])
      await printer.change(state)
      await expect.poll(viewer.heard).toContain(`"state":"${state}"`)
      viewer.leave()
      await expect.poll(printer.open).toEqual([])
    }
    await sleeps()
    // The one its tools are called on, and the last instance's: each session
    // for updates was ended.
    expect(printer.sessions()).toBeLessThanOrEqual(era === 'legacy' ? 2 : 0)
  },
)

test.concurrent(
  'a viewer whose connection is reset leaves nothing behind either',
  async (context) => {
    const { expect } = context
    const { watch, sleeps } = await withPrinter(context, 'legacy')
    const viewers = [watch(TOOL), watch(RESOURCE)]
    for (const viewer of viewers) {
      await expect.poll(viewer.heard).toContain('"state":"idle"')
    }
    viewers.forEach((viewer) => viewer.vanish())
    await sleeps()
  },
)
