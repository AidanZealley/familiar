import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { machine } from 'node:os'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  McpServer,
  type CallToolResult,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  agentTools,
  annotationsOf,
  ASLEEP,
  CONTROL_TOOL,
  FILE_CHUNK,
  type ComputerTool,
  INFO_TOOL,
  PROGRESS_MS,
  type ComputerInfo,
  PERSON_USED,
  type AgentToolName,
} from '../tools.ts'
import { KEEP_TEXT } from '../shorten.ts'
import type { Activity } from './activity.ts'
import type { Browser } from './browser.ts'
import type { CallKind, ComputerControl } from './control.ts'
import { installedOn, type Restoring } from './restore.ts'
import { writePart } from './import.ts'
import { screen } from './screen.ts'
import { runCommand } from './shell.ts'

type Args<Name extends AgentToolName> = z.infer<
  (typeof agentTools)[Name]['input']
>

type Handlers = {
  [Name in AgentToolName]: (
    args: Args<Name>,
    signal: AbortSignal,
  ) => Promise<CallToolResult>
}

const text = (text: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError,
})

const png = (data: Buffer): CallToolResult => ({
  content: [
    { type: 'image', data: data.toString('base64'), mimeType: 'image/png' },
  ],
})

/** Does `act` on the screen and answers with a screenshot after. */
const onScreen =
  <A>(act: (args: A, signal: AbortSignal) => Promise<unknown>) =>
  async (args: A, signal: AbortSignal) =>
    png(await screen.act(() => act(args, signal), signal))

/** What a call gets once the agent is going to sleep: it ran nothing. */
const ASLEEP_RESULT: CallToolResult = {
  ...text('The computer is going to sleep, so nothing ran.', true),
  _meta: { [ASLEEP]: true },
}

/**
 * Sends progress on the call `ctx` belongs to now and every `PROGRESS_MS`,
 * until the returned function stops it. Nothing if the caller asked for none.
 */
const progress = (ctx: ServerContext, message: string) => {
  const token = ctx.mcpReq._meta?.progressToken
  if (token === undefined) {
    return () => {}
  }
  let count = 0
  const send = () =>
    void ctx.mcpReq
      .notify({
        method: 'notifications/progress',
        params: { progressToken: token, progress: ++count, message },
      })
      .catch(() => {})
  send()
  const timer = setInterval(send, PROGRESS_MS)
  return () => clearInterval(timer)
}

const WAITING = 'Waiting for the person to hand back the computer.'

/** What a tool does, for `control`: the browser and screen tools use the display. */
const kindOf = (name: string, tool: ComputerTool): CallKind => {
  const browser = name.startsWith('browser_')
  return {
    reads: tool.reads === true,
    display: browser || name.startsWith('screen_'),
    private: browser,
  }
}

/**
 * The computer's MCP server, one per connection, over the machine's one
 * browser, file system, `activity`, which counts every call but a look
 * (the info tool), and `control`, which says whether a call may run while
 * a person takes over. `home` is where commands run and relative paths
 * start. Familiar tools wait for `restored` to finish, and the first to run
 * carries its note.
 */
export function computerServer(
  browser: Browser,
  home: string,
  activity: Activity,
  control: ComputerControl,
  restored: Restoring,
) {
  const handlers: Handlers = {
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
    browser_type: async ({ ref, text: value, submit }, signal) =>
      text(
        await browser.use(async (page) => {
          const field = page.locator(`aria-ref=${ref}`)
          await field.fill(value, { signal })
          if (submit) {
            await field.press('Enter', { signal })
          }
        }),
      ),
    browser_sign_in: async ({ controls, ...login }, signal) => {
      const result = await browser.signIn(login, controls, signal)
      return text(result.text, result.isError)
    },
    screen_screenshot: async (_args, signal) =>
      png(await screen.screenshot(signal)),
    screen_click: onScreen(
      ({ x, y, button = 'left', double = false }, signal) =>
        screen.click(x, y, button, double, signal),
    ),
    screen_type: onScreen(({ text }, signal) => screen.type(text, signal)),
    screen_key: onScreen(({ keys }, signal) =>
      screen.key(keys.split(/\s+/).filter(Boolean), signal),
    ),
    screen_scroll: onScreen(({ x, y, direction, amount = 3 }, signal) =>
      screen.scroll(x, y, direction, amount, signal),
    ),
    run_command: async ({ command, timeout_seconds = 60 }, signal) => {
      const { code, output, timedOut } = await runCommand(command, {
        cwd: home,
        timeoutMs: timeout_seconds * 1000,
        signal,
      })
      const status = timedOut
        ? `Stopped after ${timeout_seconds} seconds.`
        : `Exit code ${code}.`
      // The status last, as the host keeps the end of long output.
      return text(`${output}\n${status}`, code !== 0)
    },
    read_file: async ({ path }) =>
      text((await readFile(resolve(home, path), 'utf8')).slice(0, KEEP_TEXT)),
    write_file: async ({ path, content }) => {
      const file = resolve(home, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content)
      return text(`Wrote ${file}.`)
    },
    export_file: async ({ path, offset }) => {
      const source = resolve(home, path)
      // Checked before opening, as opening a pipe would wait for its writer.
      if (!(await stat(source)).isFile()) {
        return text('Only a regular file can be exported.', true)
      }
      const file = await open(source)
      try {
        const { buffer, bytesRead } = await file.read(
          Buffer.alloc(FILE_CHUNK),
          0,
          FILE_CHUNK,
          offset,
        )
        const blob = buffer.toString('base64', 0, bytesRead)
        const uri = pathToFileURL(source).href
        return { content: [{ type: 'resource', resource: { uri, blob } }] }
      } finally {
        await file.close()
      }
    },
    import_file: async (part) => {
      const path = await writePart(resolve(home, 'Downloads'), part)
      return path
        ? { content: [], structuredContent: { path } }
        : { content: [] }
    },
  }

  const server = new McpServer({ name: 'familiar-computer', version: '1.0.0' })
  for (const [name, tool] of Object.entries(agentTools)) {
    const handle = handlers[name as AgentToolName] as (
      args: unknown,
      signal: AbortSignal,
    ) => Promise<CallToolResult>
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input as z.ZodObject,
        annotations: annotationsOf(tool),
      },
      async (args, ctx) => {
        const result = await activity.run(
          name,
          args,
          async (call): Promise<CallToolResult> => {
            const { signal } = ctx.mcpReq
            let stopWaiting = () => {}
            try {
              // A computer made again finishes restoring first, so the call
              // finds what it had. Not under `control`, so a person taking
              // over doesn't wait for it.
              await restored.done
              const outcome = await control.run(
                call,
                kindOf(name, tool),
                signal,
                () => (stopWaiting = progress(ctx, WAITING)),
                // Its own failure is its result, so a note still goes with it,
                // as does what restoring put back, for the first to run.
                async (): Promise<CallToolResult> => {
                  const note = restored.takeNote()
                  const result = await handle(args, signal).catch(
                    (error: unknown) =>
                      text(
                        error instanceof Error ? error.message : String(error),
                        true,
                      ),
                  )
                  return note
                    ? {
                        ...result,
                        content: [
                          { type: 'text', text: note },
                          ...result.content,
                        ],
                      }
                    : result
                },
              )
              if (!outcome.ran) {
                return {
                  ...text(outcome.note, true),
                  _meta: { [PERSON_USED]: true },
                }
              }
              const { value: result, note } = outcome
              return note
                ? {
                    ...result,
                    _meta: { ...result._meta, [PERSON_USED]: true },
                    content: [{ type: 'text', text: note }, ...result.content],
                  }
                : result
            } catch (error) {
              return text(
                error instanceof Error ? error.message : String(error),
                true,
              )
            } finally {
              stopWaiting()
            }
          },
        )
        return result ?? ASLEEP_RESULT
      },
    )
  }
  server.registerTool(
    CONTROL_TOOL,
    {
      description:
        'For the host, never a model: a person has control of the computer until this call is cancelled.',
      inputSchema: z.object({}),
    },
    async (_args, ctx) =>
      (await activity.run(
        CONTROL_TOOL,
        {},
        async () => {
          let stop = () => {}
          try {
            const refused = await control.hold(ctx.mcpReq.signal, () => {
              stop = progress(ctx, 'The person has control.')
            })
            return refused ? text(refused, true) : text('Handed back.')
          } finally {
            stop()
          }
        },
        { unlisted: true },
      )) ?? ASLEEP_RESULT,
  )
  server.registerTool(
    INFO_TOOL,
    {
      description:
        'For the host, never a model: the open tabs, the system and what is installed, as JSON.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { doing, lastUsed } = activity.now()
      const info: ComputerInfo = {
        lastUsed,
        control: control.current(),
        doing: doing?.map((call) =>
          control.waits(call) ? { ...call, waiting: true as const } : call,
        ),
        tabs: await browser.tabs(),
        system: { os: await osName(), architecture: machine() },
        ...(await installedOn(home)),
      }
      return text(JSON.stringify(info))
    },
  )
  return server
}

/** The distribution's name, such as "Debian GNU/Linux 13 (trixie)". */
const osName = async () =>
  (await readFile('/etc/os-release', 'utf8').catch(() => '')).match(
    /^PRETTY_NAME="?([^"\n]*)"?$/m,
  )?.[1]
