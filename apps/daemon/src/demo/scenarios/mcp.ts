import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import type { McpStdioFactory, PluginFetch, Workspace } from '@familiar-ai/core'
import {
  InMemoryTransport,
  Server,
  WebStandardStreamableHTTPServerTransport,
  type Tool,
  type ToolAnnotations,
} from '@modelcontextprotocol/server'
import {
  devices,
  PRINT_STATUS,
  printStatus,
  watchPrint,
} from '../household/devices.ts'
import { offeredTools, type Scenario } from './scenario.ts'

// Pretend MCP services, so the Connections page has real connections in every
// state without the demo reaching a network or starting a process.
const DEMO_TOKEN = 'demo-token'

const echo: Tool = {
  name: 'echo',
  description: 'Replies with the text it is given.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
}

/** Tools that answer without doing anything, described as the real ones would be. */
const pretend = (
  annotations: ToolAnnotations,
  tools: Record<string, string>,
): Tool[] =>
  Object.entries(tools).map(([name, description]) => ({
    name,
    description,
    inputSchema: { type: 'object' },
    annotations,
  }))

// Hints as each kind of tool would declare them; the services are closed
// worlds unless a tool says otherwise.
const reads: ToolAnnotations = { readOnlyHint: true, openWorldHint: false }
const sets: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const acts: ToolAnnotations = { ...sets, idempotentHint: false }
const destroys: ToolAnnotations = { ...sets, destructiveHint: true }

// Keyed by host. Any other host under demo.invalid, and any local command,
// serves echo, so a server added from the page can be tried in chat.
const services: Record<string, Tool[]> = {
  'home.demo.invalid': [
    ...pretend(reads, {
      get_live_context: 'Gets the current state of every exposed device.',
      list_areas: 'Lists the areas of the home.',
      list_devices: 'Lists devices, optionally in one area.',
      get_history: 'Gets how a device’s state changed over a period.',
      get_logbook: 'Gets recent events, such as doors opening.',
    }),
    ...pretend(
      { ...reads, openWorldHint: true },
      { get_weather: 'Gets the forecast for the home’s location.' },
    ),
    ...pretend(sets, {
      turn_on: 'Turns a device or area on.',
      turn_off: 'Turns a device or area off.',
      set_brightness: 'Sets a light’s brightness.',
      set_colour: 'Sets a light’s colour.',
      set_temperature: 'Sets a thermostat’s target temperature.',
      set_hvac_mode: 'Sets heating or cooling to off, heat, cool or auto.',
      open_cover: 'Opens a blind, curtain or garage door.',
      close_cover: 'Closes a blind, curtain or garage door.',
      lock: 'Locks a lock.',
      unlock: 'Unlocks a lock.',
      media_pause: 'Pauses a media player.',
      media_play: 'Resumes a media player.',
      set_volume: 'Sets a media player’s volume.',
    }),
    ...pretend(acts, {
      toggle: 'Switches a device between on and off.',
      start_vacuum: 'Sends the robot vacuum to clean.',
    }),
  ],
  'notes.demo.invalid': [
    ...pretend(reads, {
      search_notes: 'Searches your notes by keyword.',
      read_note: 'Reads a note in full.',
      list_tags: 'Lists the tags your notes use.',
    }),
    ...pretend(acts, {
      create_note: 'Creates a note with a title and text.',
      append_to_note: 'Adds text to the end of a note.',
    }),
  ],
  'printer.demo.invalid': [
    ...pretend(reads, {
      printer_status: 'Gets the printer’s state, temperatures and progress.',
      list_files: 'Lists the files ready to print.',
    }),
    ...pretend(acts, { start_print: 'Starts printing a file.' }),
    ...pretend(sets, {
      pause_print: 'Pauses the current print.',
      set_bed_temperature: 'Sets the print bed’s temperature.',
    }),
    ...pretend(destroys, { cancel_print: 'Cancels the current print.' }),
  ],
  'shopping.demo.invalid': [
    ...pretend(reads, {
      list_shopping: 'Lists the shopping, with what has been bought.',
    }),
    {
      name: 'add_shopping_item',
      description: 'Adds something to the shopping list.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
      annotations: acts,
    },
    {
      name: 'set_shopping_item_bought',
      description: 'Marks something on the shopping list as bought, or not.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'number' }, bought: { type: 'boolean' } },
        required: ['id', 'bought'],
      },
      annotations: sets,
    },
  ],
  // Asks the person mid-call, as Topsail does before a print. Its printer's
  // status is also a resource to subscribe to.
  'bench.demo.invalid': [
    ...pretend(reads, {
      bench_status: 'Gets what the workbench’s printer is doing.',
    }),
    ...pretend(sets, {
      pause_print: 'Pauses the current print.',
      resume_print: 'Resumes a paused print.',
    }),
    ...pretend(destroys, { cancel_print: 'Cancels the current print.' }),
    {
      name: 'start_print',
      description: 'Starts printing a file. Asks the person first.',
      inputSchema: {
        type: 'object',
        properties: { file: { type: 'string' } },
        required: ['file'],
      },
      annotations: { ...acts, destructiveHint: true },
    },
    {
      name: 'log_spool',
      description: 'Logs a new filament spool, asking the person for details.',
      inputSchema: { type: 'object' },
      annotations: acts,
    },
  ],
  'mcp-server-time': pretend(reads, {
    get_current_time: 'Gets the current time in a time zone.',
    convert_time: 'Converts a time between time zones.',
  }),
}

function serve(tools: Tool[], host = '') {
  const prints = host === 'bench.demo.invalid'
  const server = new Server(
    { name: 'familiar-demo', version: '1.0.0' },
    {
      capabilities: {
        tools: {},
        ...(prints && { resources: { subscribe: true } }),
      },
    },
  )
  if (prints) {
    servePrint(server)
  }
  server.setRequestHandler('tools/list', () => ({ tools }))
  server.setRequestHandler('tools/call', async ({ params }, context) => {
    const text = (text: string) => ({
      content: [{ type: 'text' as const, text }],
    })
    const device = devices[host]?.[params.name]
    if (device) {
      const outcome = await device(params.arguments ?? {})
      return 'problem' in outcome
        ? { ...text(outcome.problem), isError: true }
        : text(
            typeof outcome.value === 'string'
              ? outcome.value
              : JSON.stringify(outcome.value),
          )
    }
    switch (params.name) {
      case 'echo':
        return text(String(params.arguments?.text ?? ''))
      case 'start_print': {
        const file = String(params.arguments?.file ?? 'benchy.gcode')
        const answer = await context.mcpReq.elicitInput(
          {
            message: `Start printing ${file}? Make sure the bed is clear.`,
            requestedSchema: {
              type: 'object',
              properties: {
                approve: { type: 'boolean', title: 'Run this action' },
              },
              required: ['approve'],
            },
          },
          { timeout: 24 * 60 * 60_000 },
        )
        return answer.action === 'accept' && answer.content?.approve
          ? text(`Printing ${file}.`)
          : { ...text('The person declined this action.'), isError: true }
      }
      case 'log_spool': {
        const answer = await context.mcpReq.elicitInput(
          {
            message: 'Tell me about the new spool.',
            requestedSchema: {
              type: 'object',
              properties: {
                name: { type: 'string', title: 'Name', maxLength: 40 },
                material: {
                  type: 'string',
                  title: 'Material',
                  oneOf: [
                    { const: 'pla', title: 'PLA' },
                    { const: 'petg', title: 'PETG' },
                    { const: 'abs', title: 'ABS' },
                  ],
                },
                grams: {
                  type: 'integer',
                  title: 'Weight (g)',
                  minimum: 0,
                  maximum: 5000,
                  default: 1000,
                },
                dried: { type: 'boolean', title: 'Dried', default: false },
              },
              required: ['name', 'material'],
            },
          },
          { timeout: 24 * 60 * 60_000 },
        )
        return answer.action === 'accept'
          ? text(`Logged ${JSON.stringify(answer.content)}.`)
          : text('The person didn’t log a spool.')
      }
      default:
        return text('Done.')
    }
  })
  return server
}

/** The bench's printer, as a resource that says when it changes. */
function servePrint(server: Server) {
  let stop: (() => void) | undefined
  const end = () => {
    stop?.()
    stop = undefined
  }
  server.setRequestHandler('resources/list', () => ({
    resources: [{ uri: PRINT_STATUS, name: 'Printer status' }],
  }))
  server.setRequestHandler('resources/read', () => ({
    contents: [{ uri: PRINT_STATUS, text: printStatus() }],
  }))
  server.setRequestHandler('resources/subscribe', () => {
    stop ??= watchPrint(
      () => void server.sendResourceUpdated({ uri: PRINT_STATUS }),
    )
    return {}
  })
  server.setRequestHandler('resources/unsubscribe', () => {
    end()
    return {}
  })
  server.onclose = end
}

const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>()

/** Any token but the demo's is rejected, so the page can show a refused one. */
export const demoMcpFetch: PluginFetch = async (input, init) => {
  const request = new Request(input, init)
  const { host, hostname } = new URL(request.url)
  if (!hostname.endsWith('.demo.invalid')) {
    throw new TypeError(`connect ECONNREFUSED ${host}`)
  }
  const auth = request.headers.get('authorization')
  if (auth && auth !== `Bearer ${DEMO_TOKEN}`) {
    return new Response(null, { status: 401 })
  }
  let transport = sessions.get(request.headers.get('mcp-session-id') ?? '')
  if (!transport) {
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
    })
    await serve(services[hostname] ?? [echo], hostname).connect(transport)
  }
  const response = await transport.handleRequest(request)
  if (transport.sessionId) {
    sessions.set(transport.sessionId, transport)
  }
  return response
}

export const demoMcpStdio: McpStdioFactory = ({ command, args }) => {
  const [client, server] = InMemoryTransport.createLinkedPair()
  const program = [command, ...args].join(' ')
  void serve(
    args.includes('mcp-server-time') ? services['mcp-server-time'] : [echo],
  ).connect(server)
  // Like a process that exits after a while, so Disconnected and Reconnect show.
  if (program.includes('flaky')) {
    setTimeout(() => void server.close(), 20_000)
  }
  return client
}

export async function seedMcp(workspace: Workspace) {
  const http = (name: string, url: string, bearer = false) =>
    workspace.mcp.add({
      name,
      transport: {
        type: 'http',
        url,
        auth: { type: bearer ? 'bearer' : 'none' },
      },
    })
  const stdio = (name: string, command: string, ...args: string[]) =>
    workspace.mcp.add({ name, transport: { type: 'stdio', command, args } })

  await http('home-assistant', 'http://home.demo.invalid:8123/api/mcp', true)
  await workspace.connections.setSecret(
    { kind: 'mcp', name: 'home-assistant' },
    'token',
    DEMO_TOKEN,
  )
  await workspace.connections.updateToolSettings(
    { kind: 'mcp', name: 'home-assistant' },
    'unlock',
    { askBeforeRunning: true },
  )
  await http('notes', 'https://notes.demo.invalid/mcp')
  await http('bench', 'http://bench.demo.invalid/mcp')
  await workspace.mcp.setListenForUpdates('bench', true)
  await http('shopping', 'https://shopping.demo.invalid/mcp')
  await http('printer', 'http://printer.demo.invalid/mcp', true)
  await http('nas', 'http://nas.local:8080/mcp')
  await stdio(
    'time',
    'uvx',
    'mcp-server-time',
    '--local-timezone=Europe/London',
  )
  await stdio('scratch', 'node', '/home/demo/flaky-server.js')
}

export const mcp: Scenario = {
  start: (context) => {
    const name = offeredTools(context).find((tool) =>
      /^mcp__[a-z0-9-]+__echo$/.test(tool),
    )
    return name
      ? fauxAssistantMessage(
          fauxToolCall(name, { text: 'Hello from an MCP server.' }),
          { stopReason: 'toolUse' },
        )
      : fauxAssistantMessage(
          'No echo tool is connected. On the Connections page, add an HTTP server at http://echo.demo.invalid/mcp.',
        )
  },
}

// A code mode script that calls two of Home Assistant's tools, so the chat
// shows each call under the script.
const homeScript = `const areas = await tools.mcp__home_assistant__list_areas({})
const devices = await tools.mcp__home_assistant__list_devices({})
return { areas, devices }`

export const script: Scenario = {
  start: () =>
    fauxAssistantMessage(fauxToolCall('codemode', { code: homeScript }), {
      stopReason: 'toolUse',
    }),
  replies: {
    codemode: () =>
      fauxAssistantMessage('I checked the areas and devices with a script.'),
  },
}
