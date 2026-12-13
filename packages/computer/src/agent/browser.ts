import { randomBytes } from 'node:crypto'
import {
  chromium,
  type BrowserContext,
  type Download,
  type Page,
  type Worker,
} from 'playwright'
import type { z } from 'zod'
import { KEEP_TEXT } from '../shorten.ts'
import type { signInControls } from '../tools.ts'
import { aborted } from './control.ts'
import { EXTENSION_DIR } from './layout.ts'
import { readPart } from './read-part.ts'
import { signIn, type SavedLogin } from './sign-in.ts'

const SEALED =
  "The open page is hidden from you, as a password was filled into it. Use browser_navigate to carry on: it opens the address in a new tab. If the login needs the person, such as for a code, ask them to take over the browser and finish in the login's tab."
const NOT_WEB =
  "The open tab isn't a web page, so the browser tools can't use it. Use browser_navigate to open one."
const STARTED =
  'The browser has just started, so any pages opened before are gone.\n\n'
const CHOOSER =
  "That opened a file chooser, which was closed: to give the page a file on the computer, use browser_upload with this element's ref.\n\n"

/**
 * The computer's browser: full Chromium (`channel: 'chromium'`), visible on
 * the display in a maximised window sized by the window manager, so a person
 * watching sees it. Its profile is kept in `profileDir`. It uses the proxy in
 * `HTTPS_PROXY`, if any, as a Docker computer must. It starts on first use
 * and again after it closes or crashes.
 *
 * This is the one place that gives a tool a page, so the one place that
 * decides whether it may have it. It must be a web page, and not sealed:
 * from just before `signIn` fills a saved password, or a person hands back
 * with a password filled in, the document that holds it is never shown to the
 * Familiar or acted on for it, until another document replaces it or its page
 * closes. `agentControl` runs its
 * methods one at a time, and never while a person has control.
 */
export function openBrowser(
  profileDir: string,
  { headless = false, extension = EXTENSION_DIR } = {},
) {
  let running: Promise<BrowserContext> | undefined
  /**
   * Each sealed page, with the loader ID of the document it then held, or
   * undefined if it couldn't say, which seals the page for good.
   */
  const seals = new WeakMap<Page, string | undefined>()
  /** Whether the action under way has opened a file chooser. */
  let chooser = false
  /**
   * What's been downloaded and not collected, by an ID that's never used
   * again. Chromium deletes the files as it closes.
   */
  const downloads = new Map<string, Download>()

  const launch = async () => {
    const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy
    const context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chromium',
      headless,
      // Pages are the window's size, not one Playwright picks.
      viewport: null,
      args: [
        '--start-maximized',
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
      ignoreDefaultArgs: ['--disable-extensions'],
      ...(proxy && { proxy: { server: proxy } }),
    })
    context.on('close', () => {
      running = undefined
      downloads.clear()
    })
    context.on('download', (download) =>
      downloads.set(randomBytes(4).toString('hex'), download),
    )
    // Listening is what keeps Chromium's own file dialog from opening.
    const intercept = (page: Page) =>
      page.on('filechooser', () => {
        chooser = true
      })
    context.pages().forEach(intercept)
    context.on('page', intercept)
    return context
  }

  /**
   * The page the browser shows: its active tab, which the person may have
   * switched to. And whether the browser has just started, so earlier pages
   * are gone. It starts the browser, or opens a tab, if needed.
   */
  const current = async () => {
    const started = !running
    running ??= launch().catch((error) => {
      running = undefined
      throw error
    })
    const context = await running
    return {
      page: (await shown(context)) ?? (await context.newPage()),
      started,
    }
  }

  /** Whether `page` still holds the sealed document, or can't say. */
  const isSealed = async (page: Page) => {
    if (!seals.has(page)) {
      return false
    }
    const loader = seals.get(page)
    if (loader === undefined) {
      return true
    }
    return (await within(loaderOf(page), loader).catch(() => loader)) === loader
  }

  /** Throws, saying why, unless a tool may see `page` as it is now. */
  const allow = async (page: Page) => {
    if (await isSealed(page)) {
      throw new Error(SEALED)
    }
    if (page.url() !== BLANK && !isWebAddress(page.url())) {
      throw new Error(NOT_WEB)
    }
  }

  /** The page as text, with a ref for each element, up to `KEEP_TEXT`. */
  const snapshot = async (page: Page, started: boolean) => {
    // Checked again, as what was done may have led to another page.
    await allow(page)
    const text = `Page: ${await page.title()}\nAddress: ${page.url()}\n\n${await snapshotWithoutPasswords(page)}`
    return (
      (started ? STARTED : '') +
      (chooser ? CHOOSER : '') +
      [...downloads]
        .map(
          ([id, download]) =>
            `Download ${id}: ${download.suggestedFilename()}\n`,
        )
        .join('') +
      text.slice(0, KEEP_TEXT)
    )
  }

  /**
   * The snapshot after something was done to `page`. If it can't be had, as
   * when that closed the page, it was still done: an error would have the
   * Familiar do it again.
   */
  const after = (page: Page, started: boolean) =>
    snapshot(page, started).catch(
      (error: Error) =>
        `Done, but the page can't be shown now: ${error.message}\n\nUse browser_snapshot to see what's open before doing it again.`,
    )

  return {
    /** Starts the browser, or opens a tab, if needed, so a person finds one. */
    open: current,
    /** Does `act`, if anything, on the shown page, and answers with its snapshot after. */
    use: async (act?: (page: Page) => Promise<unknown>) => {
      const { page, started } = await current()
      await allow(page)
      chooser = false
      if (!act) {
        return snapshot(page, started)
      }
      await act(page)
      return after(page, started)
    },
    /**
     * Opens `url` and answers with its snapshot: the way on from any page.
     * From a sealed one it opens a new tab, so a login still being sent
     * isn't cancelled.
     */
    navigate: async (url: string, signal: AbortSignal) => {
      if (!isWebAddress(url)) {
        throw new Error('Only http and https addresses can be opened.')
      }
      const { page: open, started } = await current()
      const page = (await isSealed(open))
        ? await open.context().newPage()
        : open
      chooser = false
      const settled = new AbortController()
      const download = page.waitForEvent('download', {
        signal: settled.signal,
      })
      download.catch(() => {})
      try {
        await page.goto(url, { signal })
      } catch (error) {
        // An address that's a file leaves the page as it was, and is listed.
        if (!String(error).includes('Download is starting')) {
          throw error
        }
        await download
      } finally {
        settled.abort()
      }
      return snapshot(page, started)
    },
    /** A PNG of the shown page. */
    screenshot: async (signal: AbortSignal) => {
      const { page } = await current()
      await allow(page)
      return page.screenshot({ type: 'png', signal })
    },
    /**
     * Seals every page a person leaves a password filled in on, as they hand
     * back. Never throws: a page that can't say in time is sealed too.
     */
    sealFilled: async () => {
      const context = await running?.catch(() => undefined)
      await Promise.all(
        (context?.pages() ?? []).map(async (page) => {
          // Read first, so a document that then replaces it isn't sealed.
          const loader = await within<string | undefined>(
            loaderOf(page),
            undefined,
          ).catch(() => undefined)
          if (
            !(await isSealed(page)) &&
            (await within(holdsPassword(page), true).catch(() => true))
          ) {
            seals.set(page, loader)
          }
        }),
      )
    },
    /** Fills and submits a saved login on the shown page: see `signIn`. */
    signIn: async (
      login: SavedLogin,
      controls: z.infer<typeof signInControls>,
      signal: AbortSignal,
    ) => {
      const { page } = await current()
      await allow(page)
      return signIn(
        page,
        login,
        controls,
        async () => void seals.set(page, await loaderOf(page)),
        signal,
      )
    },
    /**
     * Clicks `ref` and gives `file` to the chooser that opens, from memory,
     * so nothing is deleted before the page submits it.
     */
    upload: async (
      ref: string,
      file: { name: string; buffer: Buffer },
      signal: AbortSignal,
    ) => {
      const { page, started } = await current()
      await allow(page)
      const opening = page.waitForEvent('filechooser', {
        timeout: 10_000,
        signal,
      })
      opening.catch(() => {})
      // Awaited alone, so no click outlives the call and lands later.
      await page.locator(`aria-ref=${ref}`).click({ timeout: 10_000, signal })
      const opened = await opening
      // Playwright tells the type from the name.
      await opened.setFiles({ ...file, mimeType: '' }, { signal })
      chooser = false
      return after(page, started)
    },
    /**
     * Part of a download, once it has finished: see `readPart`. It's deleted
     * once its end has been read.
     */
    download: async (id: string, offset: number, signal: AbortSignal) => {
      const download = downloads.get(id)
      if (!download) {
        throw new Error('That download has gone. Download it again.')
      }
      const path = await Promise.race([download.path(), aborted(signal)])
      if (!path) {
        throw signal.reason
      }
      const part = await readPart(path, download.suggestedFilename(), offset)
      if (offset >= part.structuredContent.size) {
        downloads.delete(id)
        await download.delete()
      }
      return part
    },
    /** Its open pages, without starting it: none while it isn't running. */
    tabs: async () => {
      const context = await running?.catch(() => undefined)
      return Promise.all(
        (context?.pages() ?? []).map(async (page) => ({
          // A page mid-navigation can't say until it lands.
          title: await within(page.title(), ''),
          url: page.url(),
        })),
      )
    },
    close: async () => {
      const context = await running?.catch(() => undefined)
      await context?.close()
    },
  }
}

/** The blank page a new tab starts on. */
const BLANK = 'about:blank'

const isWebAddress = (url: string) =>
  ['http:', 'https:'].includes(URL.parse(url)?.protocol ?? '')

/** The loader ID of the document `page` holds: a new one has another. */
async function loaderOf(page: Page) {
  const session = await page.context().newCDPSession(page)
  try {
    return (await session.send('Page.getFrameTree')).frameTree.frame.loaderId
  } finally {
    await session.detach()
  }
}

/**
 * Whether a password is filled in anywhere on `page`: in a password field, or
 * one that says it's for a password, as a "show password" button may have
 * made it plain text.
 */
async function holdsPassword(page: Page) {
  const filled = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame
          .locator('input:is([type=password], [autocomplete$="-password" i])')
          .evaluateAll((fields) =>
            fields.some(
              (field) => (field as unknown as { value: string }).value,
            ),
          ),
      ),
  )
  return filled.includes(true)
}

export type Browser = ReturnType<typeof openBrowser>

/**
 * The page's AI snapshot, which shows what's typed in each field, with
 * every password field's value masked, in any frame or open shadow root, so
 * the model never reads one, such as one a person typed.
 *
 * Fields are found by identity, not by their value, since the snapshot
 * quotes and reflows values: each password field is snapshotted alone,
 * which gives its ref, and that ref's value is masked, on its own line or on
 * a `text` line under it. If one with a value has no ref, as when it's hidden or the page changed
 * meanwhile, every value in the snapshot is masked instead.
 */
export async function snapshotWithoutPasswords(page: Page) {
  const refs = await Promise.all(
    page.frames().map(async (frame) => {
      const fields = await frame.locator('input[type=password]').all()
      return Promise.all(
        fields.map(async (field) => {
          const [value, own] = await Promise.all([
            field.inputValue({ timeout: 1000 }),
            field.ariaSnapshot({ mode: 'ai', timeout: 1000 }),
          ])
          return own.match(REF)?.[1] ?? (value ? null : undefined)
        }),
      )
    }),
  ).catch(() => [[null]])
  const found = refs.flat().filter((ref) => ref !== undefined)
  const all = found.includes(null)
  // Last, as refs lead to elements only until the next snapshot of any kind.
  const snapshot = await page.ariaSnapshot({ mode: 'ai' })
  /** Whether the latest line with a ref is masked, so the text under it is too. */
  let masking = false
  return snapshot
    .split('\n')
    .map((line) => {
      const ref = line.match(REF)?.[1]
      if (!ref) {
        return masking ? line.replace(/^(\s*- text:).*/, '$1 ••••••••') : line
      }
      masking = all || found.includes(ref)
      if (!masking) {
        return line
      }
      const field = line.match(FIELD)
      if (!field) {
        return `${line.match(/^\s*/)![0]}- hidden [ref=${ref}]`
      }
      const [, start, key, value] = field
      return value ? `${start}${key}: ••••••••` : line
    })
    .join('\n')
}

/** A snapshot line's ref. */
const REF = /\[ref=([^\]]+)\]/
/**
 * A snapshot line with a ref: its start, its key up to its last
 * attribute, unquoted, and any value after it.
 */
const FIELD = /^(\s*- )'?(.*\[ref=[^\]]+\](?: \[[^\]]*\])*)'?(?::(?: (.+))?)?$/

/** Settles with `fallback` if `promise` takes longer than 500 ms. */
const within = <T>(promise: Promise<T>, fallback: T) =>
  Promise.race([
    promise,
    new Promise<T>((done) => setTimeout(done, 500, fallback)),
  ])

/**
 * The tab the person sees, of the browser's pages, or none if it has none.
 * Pages can't say, as Playwright has every page act shown and focused, so
 * Chrome is asked, in our extension's service worker: the active tab of its
 * last focused window, as a DevTools target, which names one page.
 */
async function shown(context: BrowserContext) {
  const pages = context.pages()
  if (pages.length < 2) {
    return pages[0]
  }
  const ours = (worker: Worker) =>
    worker.url().startsWith('chrome-extension://')
  const extension =
    context.serviceWorkers().find(ours) ??
    (await context.waitForEvent('serviceworker', { predicate: ours }))
  const [active, targets] = await Promise.all([
    extension.evaluate<string | undefined>(ACTIVE_TARGET),
    Promise.all(
      pages.map(async (page) => {
        const session = await context.newCDPSession(page)
        try {
          return (await session.send('Target.getTargetInfo')).targetInfo
            .targetId
        } finally {
          await session.detach()
        }
      }),
    ),
  ])
  const page = pages[targets.indexOf(active!)]
  if (!page) {
    throw new Error("The browser couldn't say which tab is shown. Try again.")
  }
  return page
}

/** In the extension's worker: the DevTools target of the active tab. */
const ACTIVE_TARGET = `(async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  return (await chrome.debugger.getTargets()).find((target) => target.tabId === tab?.id)?.id
})()`
