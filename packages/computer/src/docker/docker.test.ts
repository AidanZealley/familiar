import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'
import {
  openWorkspace,
  type FamiliarId,
  type FileStore,
} from '@familiar-ai/core'
import type { JsonObject } from '@familiar-ai/core/extensions'
import { replyTo } from '@familiar-ai/core/diagnostics'
import { createModels, type Context } from '@familiar-ai/core/models'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { MemoryStorage } from '@familiar-ai/core/storage/memory'
import { expect, onTestFinished, test, vi } from 'vitest'
import { chunks } from '../chunks.ts'
import { computer } from '../index.ts'
import { COMPUTER_IMAGE, dockerHost } from './index.ts'
import type { ProxyLogEntry } from './proxy-log.ts'

// Familiars' Docker computers end to end, on this machine's Docker with the
// image built (`pnpm image`), or the one `COMPUTER_TEST_IMAGE` names.
// Skipped without them. It reaches the public internet.

const BASE_IMAGE = process.env.COMPUTER_TEST_IMAGE ?? COMPUTER_IMAGE
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim()
const hasImage = (() => {
  try {
    docker('image', 'inspect', BASE_IMAGE)
    return true
  } catch {
    return false
  }
})()

const owner = { id: 'owner', name: 'Owner' }

/**
 * Makes `tag` a copy of the computers' image with its own ID, as another
 * release's would have, so the test never touches the real image's tags.
 */
const imageCopy = (tag: string) =>
  execFileSync('docker', ['build', '--quiet', '--tag', tag, '-'], {
    input: `FROM ${BASE_IMAGE}\nLABEL familiar-ai.test=${tag}\n`,
    encoding: 'utf8',
  }).trim()

const call = (name: string, args: JsonObject) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

const lastResult = (context: Context) =>
  context.messages
    .findLast((message) => message.role === 'toolResult')
    ?.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n') ?? ''

/** The element named `name` in the latest snapshot the model was given. */
const ref = (context: Context, name: RegExp) =>
  lastResult(context).match(name)?.[1] ?? 'missing'

test.skipIf(!hasImage)(
  'a Familiar uses its Docker computer, which stays off the LAN, sleeps, wakes, reconnects and is removed',
  async () => {
    // Its own host ID, so it never touches another host's computers.
    const hostId = `test${randomBytes(3).toString('hex')}`
    // Images in a repository of its own, so removing old versions only
    // ever finds its own.
    const repository = `familiar-computer-${hostId}`
    const image = `${repository}:v1`
    imageCopy(image)
    const tags = () =>
      docker('image', 'ls', '--format', '{{.Tag}}', repository)
        .split('\n')
        .filter(Boolean)
        .sort()
    let maxComputers = 1
    const host = dockerHost({
      hostId,
      repository,
      tag: 'v1',
      idleMs: 5000,
      maxComputers: () => maxComputers,
    })
    const labelled = (kind: string) =>
      docker(
        kind,
        'ls',
        '-q',
        ...(kind === 'container' ? ['--all'] : []),
        '--filter',
        `label=familiar-ai.host=${hostId}`,
      )
    // Cleans up with a host of its own: the workspace has closed this one
    // by then.
    onTestFinished(async () => {
      const cleaner = dockerHost({ hostId, repository, tag: 'v1' })
      await cleaner.sync([])
      await cleaner.close()
      for (const kind of ['container', 'volume']) {
        expect(labelled(kind)).toBe('')
      }
      for (const tag of tags()) {
        docker('image', 'rm', `${repository}:${tag}`)
      }
    })

    const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const sent = randomBytes(5_000_000)
    const sentRef = { id: 'sent', name: 'sent.stl', size: sent.length }
    const files: FileStore = {
      save: async () => sentRef,
      open: async () => ({
        ...sentRef,
        bytes: (async function* () {
          yield sent
        })(),
      }),
    }
    const workspace = await openWorkspace({
      files,
      storage: new MemoryStorage(),
      models,
      chatModel: { provider: 'faux', modelId: 'faux-1' },
      timeZone: 'UTC',
      codemodeSandbox: new CodemodeSandbox(),
      plugins: [
        computer({
          host,
          files,
          exports: {
            save: async (name, bytes) => {
              let size = 0
              const hash = createHash('sha256')
              for await (const part of bytes) {
                size += part.length
                hash.update(part)
              }
              return `${name} ${size} ${hash.digest('hex')}`
            },
          },
        }),
      ],
      defaultCapabilities: { plugins: ['computer'] },
    })
    onTestFinished(() => workspace.dismiss())
    await workspace.connections.updateToolSettings(
      { kind: 'plugin', name: 'computer' },
      'browser_click',
      { askBeforeRunning: false },
    )

    // Turning the capability on gives Ada a computer, asleep until used.
    const ada = await workspace.familiars.create({ name: 'Ada' })
    const status = () => host.status(ada.id)
    await vi.waitFor(
      async () => expect(await status()).toEqual({ state: 'asleep' }),
      {
        timeout: 60_000,
        interval: 500,
      },
    )

    // Watching a sleeping computer finds no screen, and leaves it asleep.
    expect(
      await host.screen(ada.id, 'desktop', new AbortController().signal),
    ).toBe(undefined)
    expect(await status()).toEqual({ state: 'asleep' })

    // A browser task, through the workspace, wakes its browser alone.
    let final = ''
    faux.setResponses([
      call('browser_navigate', { url: 'https://example.com/' }),
      (context: Context) =>
        call('browser_click', {
          ref: ref(context, /link "[^"]*" \[ref=(\w+)\]/),
        }),
      (context: Context) => {
        final = lastResult(context)
        return fauxAssistantMessage('It leads to IANA.')
      },
    ])
    const dm = (await workspace.rooms.get(
      await workspace.rooms.dm(ada.id, owner.id),
    ))!
    await replyTo(
      dm,
      await dm.post({
        author: owner,
        text: 'Follow the link',
        requestId: 'follow',
      }),
    )
    expect(final).toContain('iana.org')
    expect(await status()).toEqual({ state: 'running', awake: ['browser'] })

    /** Runs `command` on `familiar`'s computer: its output and exit status. */
    const run = async (command: string, familiar: FamiliarId = ada.id) => {
      const result = await host.call(familiar, 'run_command', {
        command,
        timeout_seconds: 30,
      })
      return result.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n')
    }

    // Its own first call wakes the desktop. A file bigger than one message is
    // exported whole.
    expect(await run('true')).toMatch(/was asleep/)
    const sum = await run(
      'head -c 20000000 /dev/urandom > big.gcode && sha256sum < big.gcode',
    )
    faux.setResponses([
      call('export_file', { path: 'big.gcode' }),
      (context: Context) => {
        final = lastResult(context)
        return fauxAssistantMessage('Exported.')
      },
    ])
    await replyTo(
      dm,
      await dm.post({ author: owner, text: 'Export it', requestId: 'export' }),
    )
    expect(final).toContain(`big.gcode 20000000 ${sum.slice(0, 64)}`)

    // And back, as a file a person sent.
    faux.setResponses([
      call('import_file', { id: 'sent' }),
      (context: Context) => {
        final = lastResult(context)
        return fauxAssistantMessage('Imported.')
      },
    ])
    await replyTo(
      dm,
      await dm.post({
        author: owner,
        text: 'Import it',
        requestId: 'import',
        files: ['sent'],
      }),
    )
    expect(final).toContain('/Downloads/sent.stl')
    expect(await run('sha256sum < ~/Downloads/sent.stl')).toContain(
      createHash('sha256').update(sent).digest('hex'),
    )

    // Package installation works through apt's explicit proxy config even
    // with no proxy environment. The agent and installed apps stay unprivileged.
    expect(await run('id -un')).toMatch(/^computer\s+Exit code 0/)
    expect(await run('sudo -n id -u')).toMatch(/^0\s+Exit code 0/)
    const installed = await host.call(ada.id, 'run_command', {
      command:
        "env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy sudo -n sh -c 'apt-get update -o APT::Update::Error-Mode=any && apt-get install -y --no-install-recommends x11-apps'",
      timeout_seconds: 120,
    })
    expect(JSON.stringify(installed.content)).toContain('Exit code 0')
    expect(
      await run(
        'xclock & app=$!; sleep 2; xdotool search --onlyvisible --class XClock; found=$?; kill "$app"; wait "$app"; exit "$found"',
      ),
    ).toMatch(/Exit code 0/)
    expect(await run('id -un')).toMatch(/^computer\s+Exit code 0/)

    // An app with a window, started from a command, is used with the screen
    // tools, each answering with the whole screen. The display serves VNC on
    // its socket.
    expect(
      await run(
        'urxvt -geometry 60x10+100+100 & sleep 2; test -S /run/familiar/display.sock',
      ),
    ).toMatch(/Exit code 0/)
    const screen = async (tool: string, args: JsonObject) => {
      const [image] = (await host.call(ada.id, tool, args)).content
      expect(image).toMatchObject({ type: 'image', mimeType: 'image/png' })
      // A PNG's size is in its header.
      const png = Buffer.from((image as { data: string }).data, 'base64')
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 800])
    }
    await screen('screen_click', { x: 200, y: 150 })
    await screen('screen_type', { text: 'echo typed café > typed.txt' })
    await screen('screen_key', { keys: 'Return' })
    expect(await run('cat typed.txt')).toMatch(/^typed café/)

    // A viewer gets the display's VNC; leaving ends its exec.
    const container = `familiar-${hostId}-${ada.id}`
    const viewers = () =>
      docker('top', container)
        .split('\n')
        .filter((line) => /socat .*display\.sock/.test(line)).length
    const watch = async () => {
      const leave = new AbortController()
      const reader = (await host.screen(
        ada.id,
        'desktop',
        leave.signal,
      ))!.readable.getReader()
      const { value } = await reader.read()
      expect(Buffer.from(value!).toString()).toMatch(/^RFB 003\.008\n/)
      /** Resolves once the stream has ended. */
      const ended = (async () => {
        let done = false
        while (!done) {
          ;({ done } = await reader.read().catch(() => ({ done: true })))
        }
      })()
      return { leave: () => leave.abort(), ended }
    }
    const left = await watch()
    expect(viewers()).toBe(1)
    left.leave()
    await left.ended
    await vi.waitFor(() => expect(viewers()).toBe(0), {
      timeout: 5000,
      interval: 100,
    })

    // No network, only the proxy: the public internet, for the browser and
    // the shell, but nothing on the Docker host's addresses (its LAN,
    // tailnet and Docker's bridges), through the proxy or around it.
    // No interface up but loopback. Some kernels (Docker Desktop's) add idle
    // tunnel devices to every namespace; down, they route nothing.
    expect(
      await run(
        'for i in /sys/class/net/*; do [ $(($(cat $i/flags) & 1)) = 1 ] && basename $i; done; true',
      ),
    ).toMatch(/^lo\s+Exit code 0/)
    const page = await host.call(ada.id, 'browser_navigate', {
      url: 'https://example.com/',
    })
    expect(JSON.stringify(page.content)).toContain('Example Domain')

    // A look at it shows the call in flight and the open tab. A call longer
    // than the idle time keeps it awake to the end.
    const sleeping = run('sleep 8')
    await vi.waitFor(
      async () =>
        expect(await host.inspect(ada.id)).toMatchObject({
          status: { state: 'running', awake: ['desktop', 'browser'] },
          doing: [{ tool: 'run_command', target: 'sleep 8' }],
          tabs: expect.arrayContaining([
            { title: 'Example Domain', url: 'https://example.com/' },
          ]),
          memory: { used: expect.any(Number), limit: 7 * 2 ** 30 },
        }),
      { timeout: 8000, interval: 100 },
    )
    expect(await sleeping).toMatch(/^\s*Exit code 0/)
    expect(
      await run('curl -sS -o /dev/null -w "%{http_code}" https://example.com/'),
    ).toMatch(/^200/)
    // The proxy recorded it, where the computer can't look.
    const proxyLog = docker(
      'exec',
      `familiar-${hostId}-proxy`,
      'sh',
      '-c',
      'cat /var/log/familiar-proxy/*.jsonl',
    )
      .split('\n')
      .map((line) => JSON.parse(line) as ProxyLogEntry)
    const fetched = proxyLog.findLast(
      (entry) => entry.event === 'close' && entry.host === 'example.com',
    )
    expect(fetched).toMatchObject({ port: 443 })
    expect(fetched).toHaveProperty('up', expect.any(Number))
    expect((fetched as { down: number }).down).toBeGreaterThan(500)
    expect(await run('ls -A /var/log/familiar-proxy')).toMatch(
      /^\s*Exit code 0/,
    )
    const listening = createServer((_, response) => response.end('reached'))
    listening.listen(0, '0.0.0.0')
    await once(listening, 'listening')
    onTestFinished(() => void listening.close())
    const { port } = listening.address() as AddressInfo
    const addresses = Object.values(networkInterfaces())
      .flat()
      .flatMap((address) =>
        address?.family === 'IPv4' && !address.internal
          ? [address.address]
          : [],
      )
    for (const address of addresses) {
      const url = `http://${address}:${port}/`
      expect(await run(`curl -sS -m 5 ${url}`)).not.toContain('reached')
      expect(await run(`curl -sS -m 5 --noproxy '*' ${url}`)).not.toContain(
        'reached',
      )
      expect(
        await run(`sudo -n curl -sS -m 5 -x http://127.0.0.1:3128 ${url}`),
      ).not.toContain('reached')
      expect(
        await run(`sudo -n curl -sS -m 5 --noproxy '*' ${url}`),
      ).not.toContain('reached')
    }

    // A restart ends the exec the host talks through; the next call
    // connects again.
    expect(await run('echo kept > marker.txt')).toMatch(/Exit code 0/)
    await promisify(execFile)('docker', [
      'restart',
      `familiar-${hostId}-${ada.id}`,
    ])
    expect(await run('cat marker.txt')).toMatch(/kept\s+Exit code 0/)

    // Idle, it sleeps, however often it's looked at and while someone
    // watches it, whose stream then ends; the next call wakes it, saying
    // so, its disk as it was.
    const watching = await watch()
    await vi.waitFor(
      async () =>
        expect((await host.inspect(ada.id)).status).toEqual({
          state: 'asleep',
        }),
      { timeout: 30_000, interval: 200 },
    )
    await watching.ended
    // A look at a sleeping computer leaves it asleep.
    expect((await host.inspect(ada.id)).status).toEqual({ state: 'asleep' })
    expect(await status()).toEqual({ state: 'asleep' })
    const woken = await run('cat marker.txt')
    expect(woken).toMatch(/was asleep/)
    expect(woken).toMatch(/kept/)

    // Past the limit, another Familiar gets no computer and is told why,
    // until the limit, read live, is raised.
    const other = (ada.id + 1000) as FamiliarId
    await host.sync([ada.id, other])
    expect(await host.status(other)).toEqual({
      state: 'unavailable',
      reason: expect.stringMatching(/allows 1 computer at most/),
    })
    expect(await run('true', other)).toMatch(/couldn't start.*allows 1/s)
    maxComputers = 2
    expect(await host.status(other)).toEqual({ state: 'none' })

    // Turning the capability off removes its computer and disk.
    await ada.setCapabilities({ plugins: [] })
    await vi.waitFor(
      () => {
        for (const kind of ['container', 'volume']) {
          expect(
            docker(
              kind,
              'ls',
              '-q',
              ...(kind === 'container' ? ['--all'] : []),
              '--filter',
              `label=familiar-ai.familiar=${ada.id}`,
              '--filter',
              `label=familiar-ai.host=${hostId}`,
            ),
          ).toBe('')
        }
      },
      { timeout: 30_000, interval: 500 },
    )
    expect(await status()).toEqual({ state: 'none' })

    // A resource named as Bo's disk would be, that this host didn't make,
    // is neither used nor removed.
    const bo = (ada.id + 3000) as FamiliarId
    const theirs = `familiar-${hostId}-${bo}-home`
    docker('volume', 'create', theirs)
    onTestFinished(() => void docker('volume', 'rm', theirs))
    await expect(host.sync([bo])).rejects.toThrow(
      /volume called .*-home that this Familiar host didn't make/,
    )
    await host.sync([])
    expect(docker('volume', 'ls', '-q', '--filter', `name=^${theirs}$`)).toBe(
      theirs,
    )

    // After an update, a host on the new version removes old versions no
    // container uses, keeping the one Cy's computer and the proxy use...
    const cy = (ada.id + 2000) as FamiliarId
    await host.sync([cy])
    expect(await run('echo kept > marker.txt', cy)).toMatch(/Exit code 0/)
    expect(
      await run(
        'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq hello',
        cy,
      ),
    ).toMatch(/Exit code 0/)
    expect(
      await run(
        `mkdir -p .familiar && echo 'touch /usr/local/share/from-setup' > .familiar/setup.sh`,
        cy,
      ),
    ).toMatch(/Exit code 0/)
    await vi.waitFor(
      async () => expect(await host.status(cy)).toEqual({ state: 'asleep' }),
      { timeout: 30_000, interval: 500 },
    )
    imageCopy(`${repository}:unused`)
    const v2 = imageCopy(`${repository}:v2`)
    const updated = dockerHost({ hostId, repository, tag: 'v2' })
    await updated.sync([cy])
    await vi.waitFor(() => expect(tags()).toEqual(['v1', 'v2']), {
      timeout: 30_000,
      interval: 500,
    })
    // ...then wakes Cy's computer on the new one, its disk as it was and
    // what was installed put back, saying so, after which nothing uses the
    // old one.
    const updatedRun = await updated.call(cy, 'run_command', {
      command: 'cat marker.txt && hello && ls /usr/local/share/from-setup',
      timeout_seconds: 30,
    })
    expect(JSON.stringify(updatedRun.content)).toMatch(
      /updated to a new version.*Reinstalled 1 apt package \(hello\)\. Ran ~\/.familiar\/setup.sh\..*kept.*Hello, world!.*from-setup.*Exit code 0/s,
    )
    expect(
      docker(
        'container',
        'inspect',
        '--format',
        '{{.Image}}',
        `familiar-${hostId}-${cy}`,
      ),
    ).toBe(v2)
    // Each part is made again as it wakes, so its browser too.
    await updated.call(cy, 'browser_snapshot', {})
    await vi.waitFor(() => expect(tags()).toEqual(['v2']), {
      timeout: 30_000,
      interval: 500,
    })
  },
  240_000,
)

/**
 * A stand-in for the host's proxy, as a Node script: a fake site at
 * http://localhost:8000, which the real one would refuse. `/login` takes a
 * second and a half to sign in, then keeps the person signed in. `/files`
 * attaches a file, and sends it when asked; `/last` downloads it.
 */
const SITE = `
  const login = \`<title>Log in</title>
    <form>
      <input aria-label="Username"><input aria-label="Password" type="password">
      <button type="button" onclick="document.querySelector('[type=password]').type = 'text'">Show password</button>
      <button>Sign in</button>
    </form>
    <script>
      document.querySelector('form').onsubmit = async (event) => {
        event.preventDefault()
        await fetch('/session', { method: 'POST' })
        document.body.append('Welcome')
      }
    </script>\`
  const files = \`<input type="file" aria-label="Photo"><button>Send</button><script>
    document.querySelector('button').onclick = async () => {
      await fetch('/last', { method: 'PUT', body: document.querySelector('input').files[0] })
      document.body.append('Sent it')
    }
    </script>\`
  let last
  require('node:http').createServer(async (request, response) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/last') {
      if (request.method === 'PUT') {
        last = Buffer.concat(await request.toArray())
        return response.end()
      }
      response.setHeader('content-disposition', 'attachment; filename=photo.bin')
      return response.end(last)
    }
    if (pathname === '/session') {
      return setTimeout(() => {
        response.setHeader('set-cookie', 'sid=1; Max-Age=86400')
        response.end()
      }, 1500)
    }
    response.setHeader('content-type', 'text/html')
    response.end(
      pathname === '/login' ? login : pathname === '/files' ? files
        : \`<title>Home</title>\${/sid=1/.test(request.headers.cookie) ? 'signed in' : 'signed out'}\`,
    )
  }).listen('/run/familiar-proxy/proxy.sock')`

test.skipIf(!hasImage)(
  "a Familiar's browser keeps its sign-ins across sleep and out of its computer's reach",
  async () => {
    const hostId = `test${randomBytes(3).toString('hex')}`
    const [repository, tag] = BASE_IMAGE.split(/:(?=[^:]*$)/)
    const ada = 1 as FamiliarId
    const host = dockerHost({ hostId, repository, tag, idleMs: 4000 })
    onTestFinished(async () => {
      await host.sync([])
      await host.close()
    })
    const desktop = `familiar-${hostId}-${ada}`
    const texts = async (tool: string, args: JsonObject = {}) =>
      (await host.call(ada, tool, args)).content
        .map((block) => (block.type === 'text' ? block.text : block.type))
        .join('\n')

    // An earlier version's disk, with the browser's profile on it.
    const label = [
      '--label',
      `familiar-ai.host=${hostId}`,
      '--label',
      `familiar-ai.familiar=${ada}`,
    ]
    docker('volume', 'create', ...label, `${desktop}-home`)
    docker(
      'run',
      '--rm',
      '--volume',
      `${desktop}-home:/home/computer`,
      '--entrypoint',
      'sh',
      BASE_IMAGE,
      '-c',
      'mkdir -p ~/.familiar-computer/browser && touch ~/.familiar-computer/browser/Cookies && echo mine > ~/kept',
    )
    await host.sync([ada])
    const proxy = `familiar-${hostId}-proxy`
    const socket = `familiar-${hostId}-proxy-socket`
    docker('rm', '--force', proxy)
    docker(
      'run',
      '--detach',
      '--name',
      proxy,
      '--label',
      `familiar-ai.host=${hostId}`,
      '--init',
      '--volume',
      `${socket}:/run/familiar-proxy`,
      '--entrypoint',
      'node',
      BASE_IMAGE,
      '-e',
      `require('node:fs').rmSync('/run/familiar-proxy/proxy.sock', { force: true })\n${SITE}`,
    )

    // Signed in with a saved login, whose page is never seen again, and
    // whose slow login navigating on doesn't cancel.
    const origin = 'http://localhost:8000'
    const page = await texts('browser_navigate', { url: `${origin}/login` })
    const field = (name: string) =>
      page.match(new RegExp(`"${name}" \\[ref=(\\w+)\\]`))?.[1] ?? 'missing'
    expect(
      await texts('browser_sign_in', {
        origin,
        username: 'ada',
        password: 'dummy-password',
        controls: {
          username: field('Username'),
          password: field('Password'),
          submit: field('Sign in'),
        },
      }),
    ).toMatch(/^Submitted/)
    for (const tool of ['browser_snapshot', 'browser_screenshot']) {
      expect(await texts(tool)).toMatch(/hidden from you/)
    }
    await vi.waitFor(
      async () =>
        expect(await texts('browser_navigate', { url: origin })).toContain(
          'signed in',
        ),
      { timeout: 10_000, interval: 500 },
    )

    // While a person has the browser, the Familiar's looks at it wait, and
    // its shell doesn't.
    const person = new AbortController()
    const { ended } = await host.control(ada, 'browser', person.signal)
    const viewer = (await host.screen(ada, 'browser', person.signal))!
    const { value } = await viewer.readable.getReader().read()
    expect(Buffer.from(value!).toString()).toMatch(/^RFB 003\.008\n/)
    let seen: string | undefined
    const look = texts('browser_snapshot').then((text) => (seen = text))
    expect(await texts('run_command', { command: 'echo working' })).toMatch(
      /working/,
    )
    expect(await host.inspect(ada)).toMatchObject({
      control: { browser: 'person', desktop: 'familiar' },
      doing: [{ tool: 'browser_snapshot', part: 'browser', waiting: true }],
    })
    expect(seen).toBeUndefined()
    person.abort()
    await ended
    expect(await look).toMatch(/A person used your browser.*signed in/s)

    // The shell, even as root, finds no browser: not its processes, profile,
    // display or agent. What an earlier version kept there is gone.
    const run = (command: string) => texts('run_command', { command })
    expect(
      await run(
        'cat ~/kept; ls -d ~/.familiar-computer/browser; cat /proc/*/cmdline | grep -c ms-playwrigh[t]; sudo find / -xdev -name Cookies 2>/dev/null',
      ),
    ).toMatch(/mine\nls: cannot access [^\n]*\n0\n\s*Exit code/)
    const mounts = (name: string) =>
      (
        JSON.parse(
          docker('container', 'inspect', '--format', '{{json .Mounts}}', name),
        ) as { Name: string; RW: boolean }[]
      )
        .map(({ Name, RW }) => `${Name} ${RW}`)
        .sort()
    expect(mounts(desktop)).toEqual([`${desktop}-home true`, `${socket} false`])
    expect(mounts(`${desktop}-browser`)).toEqual([
      `${desktop}-browser-home true`,
      `${socket} false`,
    ])

    // A file goes from the computer to a page and back unchanged, with
    // nothing in the browser's container for the computer to reach.
    const copying = () =>
      chunks(
        host,
        ada,
        { details: async () => {} } as unknown as Parameters<typeof chunks>[2],
        {} as Parameters<typeof chunks>[3],
      )
    await run('head -c 2500000 /dev/urandom > photo.bin')
    const choose = await texts('browser_navigate', { url: `${origin}/files` })
    const refOf = (name: string) =>
      choose.match(new RegExp(`"${name}" \\[ref=(\\w+)\\]`))![1]!
    const up = copying()
    const photo = await up.read('export_file', { path: 'photo.bin' })
    await up.write('browser_upload', photo.name, photo.parts, {
      ref: refOf('Photo'),
    })
    await texts('browser_click', { ref: refOf('Send') })
    await vi.waitFor(async () =>
      expect(await texts('browser_snapshot')).toContain('Sent it'),
    )
    const listed = await texts('browser_navigate', { url: `${origin}/last` })
    const down = copying()
    const last = await down.read('browser_download', {
      id: listed.match(/Download (\w+): photo\.bin/)![1]!,
    })
    await down.write('import_file', last.name, last.parts)
    expect(await run('cmp photo.bin Downloads/photo.bin')).toMatch(
      /Exit code 0/,
    )

    // It sleeps while the computer works, and wakes still signed in.
    const working = run('sleep 12')
    await vi.waitFor(
      async () =>
        expect(await host.status(ada)).toEqual({
          state: 'running',
          awake: ['desktop'],
        }),
      { timeout: 11_000, interval: 200 },
    )
    await working
    expect(await texts('browser_navigate', { url: origin })).toMatch(
      /just started.*signed in/s,
    )
  },
  120_000,
)
