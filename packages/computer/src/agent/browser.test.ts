import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import {
  Client,
  InMemoryTransport,
  type CallToolResult,
} from '@modelcontextprotocol/client'
import { chromium, type BrowserContext } from 'playwright'
import { expect, onTestFinished, test, vi } from 'vitest'
import { CONTROL_TOOL, FILE_CHUNK, SIGN_IN_TOOL } from '../tools.ts'
import { activity } from './activity.ts'
import { browserServer } from './browser-server.ts'
import { openBrowser } from './browser.ts'
import { agentControl } from './control.ts'

// The browser tools over the agent's server, on a real Chromium and a fake
// site whose login form has a "show password" button.

const password = 'dummy-password'
const login = `<!doctype html><title>Log in</title>
  <form>
    <input aria-label="Username" name="username">
    <input aria-label="Password" name="password" type="password">
    <button type="button" id="show">Show password</button>
    <button>Sign in</button>
  </form>
  <p></p>
  <script>
    const field = document.querySelector('[type=password]')
    document.querySelector('#show').onclick = () => { field.type = 'text' }
    document.querySelector('form').onsubmit = async (event) => {
      event.preventDefault()
      const { ok } = await fetch('/session' + location.search, { method: 'POST' })
      document.querySelector('p').textContent = ok ? 'Welcome' : 'Wrong'
    }
  </script>`

/**
 * A fake site: `/login` takes `?slow`, for a slow login, or `?wrong`.
 * `/files` sends back as `/last`, a download, what was last attached, and
 * opens `/picker`, which closes itself once given a file.
 */
async function site() {
  let last = Buffer.alloc(0)
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    if (url.pathname === '/session') {
      if (url.search === '?slow') {
        await wait(1500)
      }
      const ok = url.search !== '?wrong'
      response.writeHead(ok ? 200 : 401, ok ? { 'set-cookie': 'sid=1' } : {})
      return response.end()
    }
    if (url.pathname === '/last') {
      if (request.method === 'PUT') {
        last = Buffer.concat(await request.toArray())
        return response.end()
      }
      response.setHeader('content-disposition', 'attachment; filename=a.bin')
      return response.end(last)
    }
    response.setHeader('content-type', 'text/html')
    if (url.pathname === '/picker') {
      return response.end(`<input type="file" aria-label="Pick">
        <script>document.querySelector('input').onchange = () => close()</script>`)
    }
    if (url.pathname === '/files') {
      return response.end(`<input type="file" aria-label="Photo" hidden>
        <button id="attach">Attach</button><button id="send">Send</button>
        <button onclick="window.open('/picker')">Open picker</button>
        <a href="/last">Get it</a><p></p>
        <script>
          const input = document.querySelector('input')
          const say = (text) => { document.querySelector('p').textContent = text }
          input.onchange = () => say('Attached ' + input.files[0].name)
          attach.onclick = () => input.click()
          send.onclick = async () => {
            await fetch('/last', { method: 'PUT', body: input.files[0] })
            say('Sent')
          }
        </script>`)
    }
    response.end(
      url.pathname === '/login'
        ? login
        : `<title>Home</title>${request.headers.cookie ? 'signed in' : 'signed out'}
           <input type="file" aria-label="Photo">
           <button onclick="document.querySelector('input').click()">Attach</button>`,
    )
  })
  server.listen(0)
  await once(server, 'listening')
  onTestFinished(() => void server.close())
  return `http://localhost:${(server.address() as AddressInfo).port}`
}

/** The agent on a new profile, and the browser as a person has it. */
async function agent() {
  const launch = vi.spyOn(chromium, 'launchPersistentContext')
  const browser = openBrowser(
    mkdtempSync(join(tmpdir(), 'familiar-browser-')),
    {
      headless: true,
      extension: resolve(import.meta.dirname, '../../extension'),
    },
  )
  onTestFinished(async () => {
    await browser.close()
    launch.mockRestore()
  })
  const [agentSide, hostSide] = InMemoryTransport.createLinkedPair()
  await browserServer(
    browser,
    activity(undefined, () => {}),
    agentControl('browser'),
  ).connect(agentSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(hostSide)

  const call = async (name: string, args = {}) => {
    const { content } = await client.callTool({ name, arguments: args })
    return (content as { type: string; text?: string }[])
      .map(({ type, text = type }) => text)
      .join('\n')
  }
  const raw = async (name: string, args = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult
  const ref = (snapshot: string, name: string) =>
    snapshot
      .split('\n')
      .find((line) => line.includes(`"${name}"`))!
      .match(/\[ref=([^\]]+)\]/)![1]
  return {
    call,
    raw,
    ref,
    /** Opens the login page at `address` and signs in on it, with `alongside` sent at once after. */
    signIn: async (address: string, alongside?: () => void) => {
      const page = await call('browser_navigate', { url: address })
      const done = call(SIGN_IN_TOOL, {
        origin: new URL(address).origin,
        username: 'ada',
        password,
        controls: {
          username: ref(page, 'Username'),
          password: ref(page, 'Password'),
          submit: ref(page, 'Sign in'),
        },
      })
      alongside?.()
      expect(await done).toMatch(/^Submitted/)
    },
    /** Does `work` as a person who has taken over, then hands back. */
    asPerson: async (work: (context: BrowserContext) => Promise<unknown>) => {
      const person = new AbortController()
      await new Promise<void>((held) => {
        client
          .callTool(
            { name: CONTROL_TOOL, arguments: {} },
            { signal: person.signal, onprogress: () => held() },
          )
          .catch(() => {})
      })
      await work(await launch.mock.results.at(-1)!.value)
      person.abort()
    },
  }
}

/** Every tool that shows or acts on the open page, refused. */
async function expectHidden({ call }: Awaited<ReturnType<typeof agent>>) {
  for (const [name, args] of [
    ['browser_snapshot', {}],
    ['browser_screenshot', {}],
    ['browser_click', { ref: 'e5' }],
    ['browser_type', { ref: 'e5', text: 'x' }],
    ['browser_type', { text: 'x' }],
    ['browser_key', { keys: 'Tab' }],
    ['browser_click_at', { x: 5, y: 5 }],
    ['browser_scroll', { direction: 'down' }],
  ] as const) {
    expect(await call(name, args)).toMatch(/hidden from you/)
  }
}

test.skipIf(!existsSync(chromium.executablePath()))(
  'a page a saved password was filled into is never seen again, and its login finishes',
  async () => {
    const origin = await site()
    const familiar = await agent()
    const { call, asPerson, signIn } = familiar

    // A screenshot sent alongside the sign-in waits for it, then is refused.
    let alongside: Promise<string> | undefined
    await signIn(`${origin}/login?slow`, () => {
      alongside = call('browser_screenshot')
    })
    expect(await alongside).toMatch(/hidden from you/)
    await expectHidden(familiar)

    // Going on at once doesn't cancel the slow login.
    expect(await call('browser_navigate', { url: origin })).toContain(
      'signed out',
    )
    await expect
      .poll(() => call('browser_navigate', { url: origin }))
      .toContain('signed in')

    // A login the site refused, then a person showing the password, changing
    // the hash and opening a popup, leave it hidden.
    await signIn(`${origin}/login?wrong`)
    await asPerson(async (context) => {
      const page = context.pages().at(-1)!
      await page.getByText('Wrong').waitFor()
      await page.getByText('Show password').click()
      await page.evaluate(`location.hash = 'x'`)
      const popup = context.waitForEvent('page')
      await page.evaluate(`void window.open('/home', 'popup')`)
      await (await popup).waitForURL('**/home')
      await (await popup).goto(`${origin}/other`)
      await page.bringToFront()
    })
    await expectHidden(familiar)

    // Once the person leaves the page it's seen again, and going back loads
    // it afresh, without the password.
    await asPerson(async (context) => {
      const page = context.pages().find((page) => page.url().endsWith('#x'))!
      await page.goto(`${origin}/next`)
      await page.goBack()
      expect(await page.getByLabel('Password').inputValue()).toBe('')
    })
    expect(await call('browser_snapshot')).toContain('Log in')

    // Signing in elsewhere leaves a page still sealed hidden.
    await signIn(`${origin}/login?wrong`)
    await signIn(`${origin}/login`)
    await asPerson(async (context) => {
      await context
        .pages()
        .find((page) => page.url().endsWith('?wrong'))!
        .bringToFront()
    })
    await expectHidden(familiar)
  },
  60_000,
)

test.skipIf(!existsSync(chromium.executablePath()))(
  'every page a person leaves a password typed in on is hidden once they hand back',
  async () => {
    const origin = await site()
    const familiar = await agent()
    const { call, asPerson } = familiar
    await call('browser_navigate', { url: `${origin}/login` })

    // Two at once, and the Familiar's look was already waiting.
    let waiting: Promise<string> | undefined
    await asPerson(async (context) => {
      const [first] = context.pages()
      await first!.getByLabel('Password').fill(password)
      const second = await context.newPage()
      await second.goto(`${origin}/login?two`)
      await second.getByLabel('Password').fill(password)
      waiting = call('browser_snapshot')
    })
    expect(await waiting).toMatch(/hidden from you/)
    await expectHidden(familiar)
    await asPerson((context) => context.pages()[0]!.bringToFront())
    await expectHidden(familiar)

    // A page left without one is seen as usual.
    await asPerson((context) =>
      context.pages()[0]!.getByLabel('Password').fill(''),
    )
    await expectHidden(familiar)
    await asPerson((context) => context.pages()[0]!.goto(`${origin}/login`))
    expect(await call('browser_snapshot')).toContain('Show password')
  },
  60_000,
)

test.skipIf(!existsSync(chromium.executablePath()))(
  'the browser tools use web pages only, and leave no file chooser open',
  async () => {
    const origin = await site()
    const { call, ref, asPerson } = await agent()
    const file = pathToFileURL(resolve(import.meta.filename)).href
    for (const url of [file, 'chrome://settings', 'view-source:' + origin]) {
      expect(await call('browser_navigate', { url })).toMatch(/Only http/)
    }

    // Left open by a person, such a page is no more use.
    await call('browser_navigate', { url: origin })
    await asPerson(async (context) => {
      await (await context.newPage()).goto(file)
    })
    expect(await call('browser_snapshot')).toMatch(/isn't a web page/)
    expect(await call('browser_screenshot')).toMatch(/isn't a web page/)

    const page = await call('browser_navigate', { url: origin })
    expect(page).toContain('Home')
    // A ref is never more than one, such as a selector that outlives its page.
    expect(
      await call('browser_click', { ref: `${ref(page, 'Attach')} >> button` }),
    ).toMatch(/Invalid/i)
    expect(await call('browser_click', { ref: ref(page, 'Attach') })).toMatch(
      /file chooser/,
    )
    expect(await call('browser_snapshot')).not.toMatch(/file chooser/)
  },
  60_000,
)

test.skipIf(!existsSync(chromium.executablePath()))(
  'a file goes to a page that submits it later, and comes back as a download, byte for byte',
  async () => {
    const origin = await site()
    const { call, raw, ref } = await agent()
    const sent = randomBytes(FILE_CHUNK + 3)
    const page = await call('browser_navigate', { url: `${origin}/files` })
    const part = { ref: ref(page, 'Attach'), copy: randomUUID(), name: 'a.bin' }
    for (const offset of [0, FILE_CHUNK]) {
      const blob = sent.subarray(offset, offset + FILE_CHUNK).toString('base64')
      await call('browser_upload', { ...part, offset, blob, done: false })
    }
    const attached = await call('browser_upload', {
      ...part,
      offset: sent.length,
      blob: '',
      done: true,
    })
    expect(attached).toContain('Attached a.bin')
    expect(attached).not.toMatch(/file chooser/)
    await call('browser_click', { ref: ref(attached, 'Send') })
    await expect.poll(() => call('browser_snapshot')).toContain('Sent')

    const listed = await call('browser_navigate', { url: `${origin}/last` })
    const id = listed.match(/Download (\w+): a\.bin/)![1]
    const got: Buffer[] = []
    for (let offset = 0; ;) {
      const { content } = await raw('browser_download', { id, offset })
      const [{ resource }] = content as unknown as [
        { resource: { blob: string } },
      ]
      if (!resource.blob) {
        break
      }
      got.push(Buffer.from(resource.blob, 'base64'))
      offset += got.at(-1)!.length
    }
    expect(Buffer.concat(got).equals(sent)).toBe(true)
    expect(await call('browser_download', { id, offset: 0 })).toMatch(
      /Download it again/,
    )
  },
  60_000,
)

test.skipIf(!existsSync(chromium.executablePath()))(
  'an upload whose page then closes itself is not reported as failed',
  async () => {
    const origin = await site()
    const { call, raw, ref } = await agent()
    const page = await call('browser_navigate', { url: `${origin}/files` })
    await call('browser_click', { ref: ref(page, 'Open picker') })
    await expect.poll(() => call('browser_snapshot')).toContain('"Pick"')
    const result = await raw('browser_upload', {
      ref: ref(await call('browser_snapshot'), 'Pick'),
      copy: randomUUID(),
      name: 'a.bin',
      offset: 0,
      blob: btoa('hello'),
      done: true,
    })
    expect(result).toMatchObject({
      isError: false,
      content: [{ text: expect.stringMatching(/^Done, but/) }],
    })
    expect(await call('browser_snapshot')).toContain('Open picker')
  },
  60_000,
)
