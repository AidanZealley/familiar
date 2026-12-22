import type { JsonValue } from '@earendil-works/chord/json'
import type { Workspace } from '@familiar-ai/core'

/**
 * What the household's pretend services keep, so its cards have something to
 * follow and change: a room's lights, a shopping list and a print. Kept in
 * memory, for as long as the demo runs.
 */

/** A tool's answer, or why it failed. */
export type Outcome = { value: JsonValue } | { problem: string }
type Args = Record<string, unknown>

const done: Outcome = { value: 'Done.' }

// Home Assistant, which sends each entity's state to a webhook as it changes.

type Entity = { name: string; state: string; unit?: string; area: string }

const area = 'Living room'
const entities: Record<string, Entity> = {
  'light.living_room_lamp': { name: 'Floor lamp', state: 'on', area },
  'light.living_room_ceiling': { name: 'Ceiling light', state: 'off', area },
  'light.living_room_shelf': { name: 'Shelf lights', state: 'off', area },
  'lock.front_door': { name: 'Front door', state: 'locked', area: 'Hall' },
  'sensor.living_room_temperature': {
    name: 'Living room temperature',
    state: '19.5',
    unit: '°C',
    area,
  },
  'sensor.living_room_humidity': {
    name: 'Living room humidity',
    state: '48',
    unit: '%',
    area,
  },
}

let send: (entity: string) => Promise<void> = async () => {}

/** Gives the Familiars named a webhook that hears about every entity. */
export async function seedHome(workspace: Workspace, familiars: string[]) {
  const { webhooks, receive } = workspace.monitors
  const { id, token } = await webhooks.add({ name: 'Home Assistant' })
  for (const familiar of await workspace.familiars.list()) {
    if (familiars.includes(familiar.name)) {
      await webhooks.use(id, familiar.id, true)
    }
  }
  send = async (subject) => {
    await receive(token, { kind: 'value', subject, value: entities[subject] })
  }
  for (const entity of Object.keys(entities)) {
    await send(entity)
  }
}

const turn =
  (state: string) =>
  async ({ name }: Args): Promise<Outcome> => {
    const [id, entity] =
      Object.entries(entities).find(([, entity]) => entity.name === name) ?? []
    if (!id || !entity) {
      return done
    }
    // One that never works, so a card's failure can be seen.
    if (id === 'light.living_room_shelf') {
      return { problem: 'Shelf lights aren’t responding.' }
    }
    entity.state = state
    await send(id)
    return done
  }

// The shopping list, which only its tools reach.

const shopping = [
  { id: 1, name: 'Roasted barley tea', amount: '2 boxes', bought: false },
  { id: 2, name: 'Garden twine', amount: '1 roll', bought: false },
  { id: 3, name: 'Hand fork', amount: '', bought: true },
  { id: 4, name: 'Oat milk', amount: '3 cartons', bought: false },
]

// The print, on a printer whose status is a resource clients subscribe to.

export const PRINT_STATUS = 'bench://printer/status'

const print = {
  state: 'printing',
  file: 'plant-labels.gcode',
  progress: 0.42,
  nozzle: 214.6,
  bed: 60.1,
  secondsLeft: 3480,
}
const watchers = new Set<() => void>()
let printing: ReturnType<typeof setInterval> | undefined

const changePrint = (change: Partial<typeof print>): Outcome => {
  Object.assign(print, change)
  watchers.forEach((changed) => changed())
  return done
}

const layDown = () => {
  if (print.state === 'printing') {
    const wobble = () => Math.random() - 0.5
    changePrint({
      progress: print.progress >= 1 ? 0 : Math.min(1, print.progress + 0.002),
      nozzle: 215 + wobble(),
      bed: 60 + wobble() / 2,
      secondsLeft: print.secondsLeft > 0 ? print.secondsLeft - 2 : 6_000,
    })
  } else if (print.state === 'cancelled' && Math.random() < 0.15) {
    // A while after one is cancelled, the next starts.
    changePrint({ state: 'printing', secondsLeft: 6_000 })
  }
}

export const printStatus = () => JSON.stringify(print)

/** Calls `changed` as the print goes on, which it does only while watched. */
export function watchPrint(changed: () => void) {
  watchers.add(changed)
  printing ??= setInterval(layDown, 2_000)
  return () => {
    watchers.delete(changed)
    if (!watchers.size) {
      clearInterval(printing)
      printing = undefined
    }
  }
}

/** What each host's tools do here; any other tool only says it's done. */
export const devices: Record<
  string,
  Record<string, (args: Args) => Outcome | Promise<Outcome>>
> = {
  'home.demo.invalid': {
    turn_on: turn('on'),
    turn_off: turn('off'),
    lock: turn('locked'),
    unlock: turn('unlocked'),
  },
  'shopping.demo.invalid': {
    list_shopping: () => ({ value: shopping }),
    add_shopping_item: ({ name }) => {
      shopping.push({
        id: Math.max(...shopping.map(({ id }) => id)) + 1,
        name: String(name),
        amount: '',
        bought: false,
      })
      return done
    },
    set_shopping_item_bought: ({ id, bought }) => {
      const item = shopping.find((item) => item.id === id)
      if (!item) {
        return { problem: 'That isn’t on the list any more.' }
      }
      item.bought = bought === true
      return done
    },
  },
  'bench.demo.invalid': {
    pause_print: () => changePrint({ state: 'paused' }),
    resume_print: () => changePrint({ state: 'printing' }),
    cancel_print: () =>
      changePrint({ state: 'cancelled', progress: 0, secondsLeft: 0 }),
  },
}
