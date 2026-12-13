import { browserAgentTools } from '../tools.ts'
import type { Activity } from './activity.ts'
import type { Browser } from './browser.ts'
import type { AgentControl } from './control.ts'
import { agentServer, png, text } from './server.ts'

/** Which way each direction turns the wheel, across and down. */
const WHEEL = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
} as const

/**
 * The browser's agent: the browser tools, and nothing else that reaches its
 * machine. Every call uses the one page, so they run one at a time, and wait
 * while a person has it.
 */
export const browserServer = (
  browser: Browser,
  activity: Activity,
  control: AgentControl,
) =>
  agentServer({
    tools: browserAgentTools,
    kindOf: () => ({ display: true, private: true }),
    activity,
    control,
    onTakeOver: browser.open,
    info: async () => ({ tabs: await browser.tabs() }),
    handlers: {
      browser_snapshot: async () => text(await browser.use()),
      browser_screenshot: async (_args, signal) =>
        png(await browser.screenshot(signal)),
      browser_navigate: async ({ url }, signal) =>
        text(await browser.navigate(url, signal)),
      browser_click: async ({ ref }, signal) =>
        text(
          await browser.use((page) =>
            page.locator(`aria-ref=${ref}`).click({ signal }),
          ),
        ),
      browser_click_at: async ({ x, y, button, double }) =>
        text(
          await browser.use((page) =>
            page.mouse.click(x, y, { button, clickCount: double ? 2 : 1 }),
          ),
        ),
      browser_type: async ({ ref, text: value, submit }, signal) =>
        text(
          await browser.use(async (page) => {
            if (ref === undefined) {
              await page.keyboard.insertText(value)
              if (submit) {
                await page.keyboard.press('Enter')
              }
              return
            }
            const field = page.locator(`aria-ref=${ref}`)
            await field.fill(value, { signal })
            if (submit) {
              await field.press('Enter', { signal })
            }
          }),
        ),
      browser_key: async ({ keys }) =>
        text(
          await browser.use(async (page) => {
            for (const key of keys.split(/\s+/).filter(Boolean)) {
              await page.keyboard.press(key)
            }
          }),
        ),
      browser_scroll: async ({ direction, pixels = 600, x, y }) =>
        text(
          await browser.use(async (page) => {
            const [middle, centre] = await page.evaluate<[number, number]>(
              '[innerWidth / 2, innerHeight / 2]',
            )
            await page.mouse.move(x ?? middle, y ?? centre)
            const [across, down] = WHEEL[direction]
            await page.mouse.wheel(across * pixels, down * pixels)
          }),
        ),
      browser_sign_in: async ({ controls, ...login }, signal) => {
        const result = await browser.signIn(login, controls, signal)
        return text(result.text, result.isError)
      },
    },
  })
