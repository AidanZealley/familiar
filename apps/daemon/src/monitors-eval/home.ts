import { setTimeout } from 'node:timers/promises'
import type { FamiliarId, Workspace } from '@familiar-ai/core'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'

/**
 * A mock Home Assistant: about 200 made-up entities, the same on every run,
 * whose states a timeline changes. An MCP server looks them up and acts on
 * them; a webhook sends their values, which is what monitors watch.
 */

/** What the home's webhook is called. */
export const HOME_WEBHOOK = 'Home'

export type Entity = {
  entity_id: string
  name: string
  area: string
  state: string
  unit?: string
  /** The states an enumerated sensor can report, as Home Assistant lists them. */
  options?: string[]
}

export const PRINTER_STATES = [
  'idle',
  'printing',
  'paused',
  'error',
  'finished',
]
export const APPLIANCE_STATES = [
  'idle',
  'washing',
  'rinsing',
  'spinning',
  'finished',
]

const AREAS = [
  'Living Room',
  'Kitchen',
  'Bedroom',
  'Spare Room',
  'Bathroom',
  'Office',
  'Hallway',
  'Utility Room',
  'Garage',
  'Dining Room',
  'Landing',
  'Garden',
]

const slug = (name: string) => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '_')

function entities(): Entity[] {
  const all: Entity[] = []
  const add = (
    domain: string,
    name: string,
    area: string,
    state: string | number,
    extra: Partial<Entity> = {},
  ) =>
    all.push({
      entity_id: `${domain}.${slug(name)}`,
      name,
      area,
      state: String(state),
      ...extra,
    })

  // Every room has much the same things, so names are easy to mix up.
  AREAS.forEach((area, index) => {
    add('sensor', `${area} Temperature`, area, 18 + (index % 5), {
      unit: '°C',
    })
    add('sensor', `${area} Humidity`, area, 44 + ((index * 3) % 12), {
      unit: '%',
    })
    add('sensor', `${area} Illuminance`, area, 20 + index * 7, { unit: 'lx' })
    add('binary_sensor', `${area} Motion`, area, 'off')
    add('binary_sensor', `${area} Occupancy`, area, 'off')
    add('light', `${area} Light`, area, index % 4 ? 'off' : 'on')
    add('switch', `${area} Socket`, area, 'on')
    add('sensor', `${area} Socket Power`, area, (index * 11) % 40, {
      unit: 'W',
    })
    add('sensor', `${area} Motion Battery`, area, 100 - ((index * 13) % 70), {
      unit: '%',
    })
    add('binary_sensor', `${area} Window`, area, 'off')
    add('sensor', `${area} CO2`, area, 450 + index * 17, { unit: 'ppm' })
  })

  for (const door of [
    ['Front Door', 'Hallway'],
    ['Back Door', 'Kitchen'],
    ['Patio Door', 'Dining Room'],
    ['Garage Door', 'Garage'],
    ['Shed Door', 'Garden'],
    ['Fridge Door', 'Kitchen'],
    ['Freezer Door', 'Utility Room'],
  ] as const) {
    add('binary_sensor', door[0], door[1], 'off')
  }

  add('switch', 'Dehumidifier', 'Spare Room', 'on')
  add('binary_sensor', 'Dehumidifier Tank Full', 'Spare Room', 'off')
  add('sensor', 'Dehumidifier Power', 'Spare Room', 180, { unit: 'W' })
  add('sensor', 'Dehumidifier Target Humidity', 'Spare Room', 55, { unit: '%' })
  add('binary_sensor', 'Humidifier Tank Empty', 'Bedroom', 'off')
  add('switch', 'Humidifier', 'Bedroom', 'off')

  add('sensor', 'Washing Machine State', 'Utility Room', 'idle', {
    options: APPLIANCE_STATES,
  })
  add('sensor', 'Washing Machine Power', 'Utility Room', 1, { unit: 'W' })
  add('sensor', 'Tumble Dryer State', 'Utility Room', 'idle', {
    options: APPLIANCE_STATES,
  })
  add('sensor', 'Tumble Dryer Power', 'Utility Room', 1, { unit: 'W' })
  add('sensor', 'Dishwasher State', 'Kitchen', 'idle', {
    options: APPLIANCE_STATES,
  })
  add('sensor', 'Fridge Temperature', 'Kitchen', 4, { unit: '°C' })
  add('sensor', 'Freezer Temperature', 'Utility Room', -19, { unit: '°C' })
  add('switch', 'Kettle', 'Kitchen', 'off')

  add('sensor', '3D Printer State', 'Office', 'printing', {
    options: PRINTER_STATES,
  })
  add('sensor', '3D Printer Nozzle Temperature', 'Office', 215, { unit: '°C' })
  add('sensor', '3D Printer Bed Temperature', 'Office', 60, { unit: '°C' })
  add('sensor', '3D Printer Progress', 'Office', 12, { unit: '%' })
  add('sensor', 'Office Inkjet State', 'Office', 'idle', {
    options: PRINTER_STATES,
  })
  add('sensor', 'Office Inkjet Black Ink', 'Office', 63, { unit: '%' })

  add('sensor', 'Outdoor Temperature', 'Garden', 7, { unit: '°C' })
  add('sensor', 'Outdoor Humidity', 'Garden', 81, { unit: '%' })
  add('sensor', 'Rain Today', 'Garden', 0, { unit: 'mm' })
  add('binary_sensor', 'Smoke Alarm', 'Hallway', 'off')
  add('binary_sensor', 'Kitchen Leak', 'Kitchen', 'off')
  add('binary_sensor', 'Bathroom Leak', 'Bathroom', 'off')
  add('binary_sensor', 'Utility Room Leak', 'Utility Room', 'off')
  add('person', 'Sam', 'Home', 'home')
  add('person', 'Alex', 'Home', 'not_home')

  for (const [index, plug] of [
    'TV',
    'Router',
    'NAS',
    'Coffee Machine',
    'Toaster',
    'Microwave',
    'Desk',
    'Heated Towel Rail',
    'Bike Charger',
    'Christmas Lights',
    'Aircon',
    'Heater',
  ].entries()) {
    add('switch', `${plug} Plug`, AREAS[index]!, index % 2 ? 'on' : 'off')
    add('sensor', `${plug} Plug Power`, AREAS[index]!, index % 2 ? 35 : 0, {
      unit: 'W',
    })
    add('sensor', `${plug} Plug Energy`, AREAS[index]!, 3 + index * 2, {
      unit: 'kWh',
    })
  }
  return all
}

const READ = { readOnlyHint: true }
const filters = {
  type: 'object' as const,
  properties: {
    area: { type: 'string', description: 'Only this area' },
    domain: { type: 'string', description: 'Only this domain, such as sensor' },
  },
}
const byId = {
  type: 'object' as const,
  properties: { entity_id: { type: 'string' } },
  required: ['entity_id'],
}

const TOOLS = {
  live: 'GetLiveContext',
  state: 'GetState',
} as const

export function createHome() {
  const all = entities()
  const byEntity = new Map(all.map((entity) => [entity.entity_id, entity]))

  const get = (entityId: string) => {
    const entity = byEntity.get(entityId)
    if (!entity) {
      throw new Error(`No entity ${entityId}.`)
    }
    return entity
  }

  /** What GetLiveContext answers for `args`, in the order it lists them. */
  const live = (args: Record<string, unknown> = {}) =>
    all.filter(
      (entity) =>
        (typeof args.area !== 'string' ||
          entity.area.toLowerCase() === args.area.toLowerCase()) &&
        (typeof args.domain !== 'string' ||
          entity.entity_id.startsWith(`${args.domain}.`)),
    )

  const server = () => {
    const server = new Server(
      { name: 'home-assistant', version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    server.setRequestHandler('tools/list', () => ({
      tools: [
        {
          name: TOOLS.live,
          description:
            "Current state of the home's entities, one a line in a JSON list, optionally only one area or domain.",
          inputSchema: filters,
          annotations: READ,
        },
        {
          name: TOOLS.state,
          description: "One entity's current state as JSON, by its ID.",
          inputSchema: byId,
          annotations: READ,
        },
        {
          name: 'HassTurnOn',
          description: 'Turn an entity on.',
          inputSchema: byId,
        },
        {
          name: 'HassTurnOff',
          description: 'Turn an entity off.',
          inputSchema: byId,
        },
      ],
    }))
    server.setRequestHandler('tools/call', ({ params }) => {
      const args = (params.arguments ?? {}) as Record<string, unknown>
      const text = (value: string, isError = false) => ({
        content: [{ type: 'text' as const, text: value }],
        isError,
      })
      if (params.name === TOOLS.live) {
        // One a line, so the whole list stays within a tool result's limits.
        return text(
          `[\n${live(args)
            .map((entity) => JSON.stringify(entity))
            .join(',\n')}\n]`,
        )
      }
      const entity = byEntity.get(String(args.entity_id))
      if (!entity) {
        return text(`No entity ${String(args.entity_id)}.`, true)
      }
      if (params.name === TOOLS.state) {
        return text(JSON.stringify(entity))
      }
      entity.state = params.name === 'HassTurnOn' ? 'on' : 'off'
      return text('Done.')
    })
    return server
  }

  return {
    entities: all,
    get,
    /**
     * What the home's webhook is sent of an entity: its value, with its ID
     * as the subject, as Familiar's Home Assistant integration does.
     */
    message: (entityId: string) => {
      const { name, state, unit, area } = get(entityId)
      return {
        subject: entityId,
        value: { name, state, ...(unit && { unit }), area },
      }
    },
    set: (entityId: string, state: string) => {
      get(entityId).state = state
    },
    /** A new MCP server over this home, to connect to any transport. */
    server,
    /** A client transport to this home, for the workspace's `mcpStdio`. */
    transport: () => {
      const [client, end] = InMemoryTransport.createLinkedPair()
      void server().connect(end)
      return client
    },
  }
}

export type Home = ReturnType<typeof createHome>

/**
 * Connects `home` to `workspace`, whose `mcpStdio` is its `transport`, for
 * `familiars`: its MCP server, and its webhook, which has sent its states
 * once. `send` sends those that changed since, as events.
 */
export async function connectHome(
  workspace: Workspace,
  home: Home,
  familiars: FamiliarId[],
) {
  await workspace.mcp.add({
    name: 'home',
    transport: { type: 'stdio', command: 'home', args: [] },
  })
  const deadline = Date.now() + 30_000
  while (
    !(await workspace.connections.list()).some(
      (connection) =>
        connection.kind === 'mcp' && connection.status.type === 'connected',
    )
  ) {
    if (Date.now() > deadline) {
      throw new Error('The mock home never connected.')
    }
    await setTimeout(10)
  }
  for (const familiar of familiars) {
    await workspace.familiars.get(familiar)!.setCapabilities({ mcp: ['home'] })
  }
  const { webhooks, receive } = workspace.monitors
  const webhook = await webhooks.add({ name: HOME_WEBHOOK })
  for (const familiar of familiars) {
    await webhooks.use(webhook.id, familiar, true)
  }
  const sent = new Map<string, string>()
  const send = async (kind: 'event' | 'value' = 'event') => {
    for (const { entity_id, state } of home.entities) {
      if (sent.get(entity_id) !== state) {
        sent.set(entity_id, state)
        await receive(webhook.token, { kind, ...home.message(entity_id) })
      }
    }
  }
  await send('value')
  return { webhook: webhook.id, send }
}
