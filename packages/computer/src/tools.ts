import { z } from 'zod'
import type { ComputerControl, ComputerDetail, ComputerPart } from './host.ts'

/**
 * A computer tool as both sides see it: the agent serves it over MCP, and
 * the plugin offers it to Familiars and forwards each call. A tool that
 * `reads` only looks, so it's safe to run again after a restart and needs no
 * approval; any other is an action, which Pi reports as interrupted after a
 * restart rather than running it twice, so the model looks before retrying.
 */
export type ComputerTool = {
  description: string
  input: z.ZodObject
  reads?: true
  /** For an action that is safe to approve once for all, such as opening a page. */
  harmless?: true
  /** Its result's end matters most, as a command's output does: a long one keeps that. */
  keepsEnd?: true
}

/** Only a ref itself: Playwright would read anything more as a selector. */
export const ref = z
  .string()
  .regex(/^(f\d+)?e\d+$/)
  .describe('The [ref=…] of the element, from the latest snapshot.')

/** The computer's initial display size in pixels. */
export const SCREEN = { width: 1280, height: 800 }

const point = {
  x: z
    .number()
    .int()
    .min(0)
    .describe('Pixels from the left of the screen, as in screen_screenshot.'),
  y: z
    .number()
    .int()
    .min(0)
    .describe('Pixels from the top of the screen, as in screen_screenshot.'),
}

const button = z.enum(['left', 'right', 'middle']).optional()
const double = z.boolean().optional().describe('Double-click.')
const direction = z.enum(['up', 'down', 'left', 'right'])

const pagePoint = {
  x: z
    .number()
    .int()
    .min(0)
    .describe('Pixels from the left of the page, as in browser_screenshot.'),
  y: z
    .number()
    .int()
    .min(0)
    .describe('Pixels from the top of the page, as in browser_screenshot.'),
}

/** The tools that use the Familiar's browser, which runs apart from its computer. */
const browserTools = {
  browser_snapshot: {
    description:
      "The browser's open page as text: its title, address and elements, each with a ref to use in browser_click and browser_type, and any downloads, each with an id to use in browser_download. The browser runs apart from the computer, so its files and screen aren't there.",
    input: z.object({}),
    reads: true,
  },
  browser_screenshot: {
    description: "A picture of the browser's open page.",
    input: z.object({}),
    reads: true,
  },
  browser_navigate: {
    description:
      'Opens a web address in the browser, then shows the page as browser_snapshot does.',
    input: z.object({ url: z.string().describe('A full URL.') }),
    harmless: true,
  },
  browser_click: {
    description:
      'Clicks an element on the open page, then shows the page as browser_snapshot does.',
    input: z.object({ ref }),
  },
  browser_click_at: {
    description:
      'Clicks at a point on the open page, for what has no ref, such as a map or a drawing, then shows the page as browser_snapshot does.',
    input: z.object({ ...pagePoint, button, double }),
  },
  browser_type: {
    description:
      'Replaces the text in a field on the open page, optionally pressing Enter after, then shows the page as browser_snapshot does. Without a ref, types into whatever has focus.',
    input: z.object({
      ref: ref.optional(),
      text: z.string(),
      submit: z.boolean().optional().describe('Press Enter after typing.'),
    }),
  },
  browser_key: {
    description:
      'Presses a key or key combination on the open page, then shows the page as browser_snapshot does. Names are as in KeyboardEvent.key, joined with +, such as Enter, Escape, Tab, ArrowDown, PageDown or Control+a; separate several with spaces to press them in turn.',
    input: z.object({ keys: z.string() }),
  },
  browser_scroll: {
    description:
      'Scrolls the open page with the mouse wheel, at a point or its middle, then shows the page as browser_snapshot does.',
    input: z.object({
      direction,
      pixels: z
        .number()
        .int()
        .min(1)
        .max(10_000)
        .optional()
        .describe('How far. Default 600.'),
      x: pagePoint.x.optional(),
      y: pagePoint.y.optional(),
    }),
    harmless: true,
  },
} satisfies Record<string, ComputerTool>

/** The tools that use the computer itself: its desktop, shell and files. */
const desktopTools = {
  screen_screenshot: {
    description: `A picture of the computer's whole screen: its desktop, taskbar and open windows. The browser isn't there: use the browser tools for it.`,
    input: z.object({}),
    reads: true,
  },
  screen_click: {
    description:
      'Clicks at a point on the screen, then shows the screen as screen_screenshot does.',
    input: z.object({
      ...point,
      button,
      double,
    }),
  },
  screen_type: {
    description:
      'Types text with the keyboard into whatever has focus on the screen, then shows the screen as screen_screenshot does.',
    input: z.object({ text: z.string() }),
  },
  screen_key: {
    description:
      'Presses a key or key combination, then shows the screen as screen_screenshot does. Keys are X key names joined with +, such as Return, Escape, Tab, BackSpace, ctrl+l or alt+Tab; separate several with spaces to press them in turn.',
    input: z.object({ keys: z.string() }),
  },
  screen_scroll: {
    description:
      'Scrolls with the mouse wheel at a point on the screen, then shows the screen as screen_screenshot does.',
    input: z.object({
      ...point,
      direction,
      amount: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe('Turns of the wheel. Default 3.'),
    }),
  },
  run_command: {
    description:
      'Runs a shell command on the computer, in its home directory, and returns its exit code and output. Times out after 60 seconds unless given longer, up to 10 minutes. Programs with windows show on the screen: start one in the background (ending the command with &) so the command returns. sudo needs no password. When the computer is updated to a new version, only its home folder is kept as it was: packages installed with apt or dpkg are reinstalled by themselves, and installers that write into home (pipx, npm --prefix ~/.local) need nothing, but anything else installed outside home needs a line in ~/.familiar/setup.sh, which then runs as root.',
    input: z.object({
      command: z.string(),
      timeout_seconds: z.number().int().min(1).max(600).optional(),
    }),
    keepsEnd: true,
  },
  read_file: {
    description:
      "Reads a text file on the computer. A relative path starts in the computer's home directory.",
    input: z.object({ path: z.string() }),
    reads: true,
  },
  write_file: {
    description:
      "Writes a text file on the computer, replacing it if it exists and creating its folders. A relative path starts in the computer's home directory.",
    input: z.object({ path: z.string(), content: z.string() }),
  },
} satisfies Record<string, ComputerTool>

/** Every tool a Familiar is offered as its agent runs it. */
export const computerTools = { ...browserTools, ...desktopTools }

/** The most bytes of a file one export or import call carries. */
export const FILE_CHUNK = 1024 * 1024

/** The agent's half of the plugin's `export_file`. */
export const EXPORT_TOOL = 'export_file'

/** The agent's half of the plugin's `import_file`. */
export const IMPORT_TOOL = 'import_file'

/** What a file read in parts says of itself, besides its bytes. */
export type AgentFile = { name: string; size: number }

/** The agent's half of the plugin's `browser_upload`. */
export const UPLOAD_TOOL = 'browser_upload'

/** A page's file chooser takes files smaller than this: Playwright's limit. */
export const UPLOAD_LIMIT = 50 * 1024 * 1024

/** The agent's half of the plugin's `browser_download`. */
export const DOWNLOAD_TOOL = 'browser_download'

/** The agent's half of the plugin's `sign_in`. */
export const SIGN_IN_TOOL = 'browser_sign_in'

export const signInControls = z.union([
  z.strictObject({ username: ref, password: ref, submit: ref }),
  z.strictObject({
    username: ref,
    password: ref,
    submitLabel: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe(
        'Exact accessible name of the Log In button when the snapshot has no button ref.',
      ),
  }),
])

/** One of the calls that write a file in parts: part of `copy`, at `offset`. */
const filePart = {
  copy: z.uuid(),
  name: z.string(),
  offset: z.number().int().min(0),
  blob: z.string(),
  done: z.boolean(),
}

/** What the browser's agent runs for a Familiar. */
export const browserAgentTools = {
  ...browserTools,
  [SIGN_IN_TOOL]: {
    description: 'For the host: fill and submit a saved login.',
    input: z.object({
      origin: z.string(),
      username: z.string(),
      password: z.string(),
      controls: signInControls,
    }),
  },
  [UPLOAD_TOOL]: {
    description:
      'For the host: part of the file `copy` at `offset`, starting it at 0. Once `done`, clicks `ref` and gives the file to the chooser it opens.',
    input: z.object({ ref, ...filePart }),
  },
  [DOWNLOAD_TOOL]: {
    description:
      'For the host: the bytes of a download from `offset`, once it has finished; none at its end, after which it has gone.',
    input: z.object({ id: z.string(), offset: z.number().int().min(0) }),
    reads: true,
  },
} satisfies Record<string, ComputerTool>

/**
 * What the computer's own agent runs for a Familiar: the tools it's offered
 * as they are, and those the plugin offers as more than a forwarded call.
 */
export const desktopAgentTools = {
  ...desktopTools,
  [EXPORT_TOOL]: {
    description:
      'For the host: the bytes of a file from `offset`, none at its end.',
    input: z.object({ path: z.string(), offset: z.number().int().min(0) }),
    reads: true,
  },
  [IMPORT_TOOL]: {
    description:
      'For the host: writes part of the file `copy` at `offset`, starting it at 0. Once `done`, names it in Downloads and answers its path.',
    input: z.object(filePart),
  },
} satisfies Record<string, ComputerTool>

/** Which part of a Familiar's computer runs `tool`. */
export const partOf = (tool: string): ComputerPart =>
  tool in browserAgentTools ? 'browser' : 'desktop'

/** What a tool's annotations say, as MCP and Familiar's approval read them. */
export const annotationsOf = (tool: ComputerTool) => ({
  destructiveHint: !tool.reads && !tool.harmless,
})

/**
 * Each agent's hidden tool for a person looking at the computer: what it
 * knows of its part, as JSON text (`ComputerInfo`). It's on the agent's MCP
 * server but not in `computerTools`, so no Familiar is ever offered it, and
 * it never keeps its part awake.
 */
export const INFO_TOOL = 'computer_info'

export type ComputerInfo = Pick<
  ComputerDetail,
  'doing' | 'lastUsed' | 'tabs' | 'system' | 'installed' | 'restored'
> & { control?: ComputerControl }

/**
 * Each agent's hidden tool for a person taking over its part. Like
 * `INFO_TOOL`, no Familiar is ever offered it. It lasts as long as the
 * person has control: it sends progress once they have it (or answers why
 * not, as an error), then every `PROGRESS_MS` until the call is cancelled,
 * which hands the computer back. It keeps the computer awake.
 */
export const CONTROL_TOOL = 'computer_control'

/**
 * How often the agent sends progress on a call that's waiting for a person
 * to hand back, and on the control call. The host's time limits restart on
 * each, so they don't run while waiting, and a control call stops getting
 * them only if the agent has stopped answering.
 */
export const PROGRESS_MS = 30_000

/**
 * In a result's `_meta`, set by an agent going to sleep: it ran nothing, so
 * the call is safe to send again once the computer has woken.
 */
export const ASLEEP = 'familiar-ai/asleep'

const TARGET_MAX = 80

/** What a call acts on, shortened for a glance: its URL, command, path or keys. */
export const targetOf = (args: Record<string, unknown>) => {
  const target = [args.url, args.command, args.path, args.keys].find(
    (value) => typeof value === 'string',
  ) as string | undefined
  const line = target?.replace(/\s+/g, ' ').trim()
  return line && line.length > TARGET_MAX
    ? `${line.slice(0, TARGET_MAX - 1)}…`
    : line || undefined
}

/** The result already tells the Familiar about a person using the computer. */
export const PERSON_USED = 'familiar/person-used'
