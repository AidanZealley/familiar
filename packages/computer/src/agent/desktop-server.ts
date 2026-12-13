import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { machine } from 'node:os'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { KEEP_TEXT } from '../shorten.ts'
import { desktopAgentTools, FILE_CHUNK } from '../tools.ts'
import type { Activity } from './activity.ts'
import type { AgentControl } from './control.ts'
import { writePart } from './import.ts'
import { installedOn, type Restoring } from './restore.ts'
import { screen } from './screen.ts'
import { agentServer, png, text } from './server.ts'
import { runCommand } from './shell.ts'

/** Does `act` on the screen and answers with a screenshot after. */
const onScreen =
  <A>(act: (args: A, signal: AbortSignal) => Promise<unknown>) =>
  async (args: A, signal: AbortSignal) =>
    png(await screen.act(() => act(args, signal), signal))

/**
 * The computer's own agent: its desktop, shell and files. `home` is where
 * commands run and relative paths start.
 */
export const desktopServer = (
  home: string,
  activity: Activity,
  control: AgentControl,
  restored?: Restoring,
) =>
  agentServer({
    tools: desktopAgentTools,
    kindOf: (tool) => ({
      display: tool.startsWith('screen_'),
      private: false,
    }),
    activity,
    control,
    restored,
    info: async () => ({
      system: { os: await osName(), architecture: machine() },
      ...(await installedOn(home)),
    }),
    handlers: {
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
    },
  })

/** The distribution's name, such as "Debian GNU/Linux 13 (trixie)". */
const osName = async () =>
  (await readFile('/etc/os-release', 'utf8').catch(() => '')).match(
    /^PRETTY_NAME="?([^"\n]*)"?$/m,
  )?.[1]
