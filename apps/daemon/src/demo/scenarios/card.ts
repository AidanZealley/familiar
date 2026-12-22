import type { JsonObject } from '@earendil-works/pi-durable'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import type { TranscriptContext } from '@familiar-ai/core/models'
import { CARD_GUIDE, SHOW_CARD } from '@familiar-ai/web/cards'
import type { Spec } from 'gencn'
import { PRINT_STATUS } from '../household/devices.ts'
import { offeredTools, textOf, type Scenario } from './scenario.ts'

// Cards as a model would write them, of the household's pretend devices.

const call = (tool: string, args: Record<string, unknown> = {}) => ({
  action: 'callTool',
  params: { tool, args },
})

const light = (name: string, source: string) => ({
  type: 'Switch',
  props: {
    label: name,
    checked: {
      $cond: { $state: `/data/${source}/state`, eq: 'on' },
      $then: true,
      $else: false,
    },
  },
  on: {
    turnOn: call('mcp__home-assistant__turn_on', { name }),
    turnOff: call('mcp__home-assistant__turn_off', { name }),
  },
  children: [],
})

/** Unlocking asks first, as the seed sets it to. */
const door = {
  type: 'Switch',
  props: {
    label: 'Front door locked',
    checked: {
      $cond: { $state: '/data/door/state', eq: 'locked' },
      $then: true,
      $else: false,
    },
  },
  on: {
    turnOn: call('mcp__home-assistant__lock', { name: 'Front door' }),
    turnOff: call('mcp__home-assistant__unlock', { name: 'Front door' }),
  },
  children: [],
}

const reading = (label: string, source: string) => ({
  type: 'Stat',
  props: {
    label,
    value: { $state: `/data/${source}/state` },
    unit: { $state: `/data/${source}/unit` },
  },
  children: [],
})

/** Its sources are the webhook's subjects; the webhook's ID is the guide's to say. */
const room = (webhook: string): Spec => ({
  root: 'card',
  data: {
    lamp: { webhook, subject: 'light.living_room_lamp' },
    ceiling: { webhook, subject: 'light.living_room_ceiling' },
    shelf: { webhook, subject: 'light.living_room_shelf' },
    door: { webhook, subject: 'lock.front_door' },
    temperature: { webhook, subject: 'sensor.living_room_temperature' },
    humidity: { webhook, subject: 'sensor.living_room_humidity' },
  },
  elements: {
    card: {
      type: 'Card',
      props: { title: 'Living room' },
      children: ['readings', 'lamp', 'ceiling', 'shelf', 'door'],
    },
    readings: {
      type: 'Grid',
      props: { columns: 2 },
      children: ['temperature', 'humidity'],
    },
    temperature: reading('Temperature', 'temperature'),
    humidity: reading('Humidity', 'humidity'),
    lamp: light('Floor lamp', 'lamp'),
    ceiling: light('Ceiling light', 'ceiling'),
    shelf: light('Shelf lights', 'shelf'),
    door,
  },
})

const degrees = (label: string, field: string) => ({
  type: 'Stat',
  props: {
    label,
    unit: '°C',
    value: {
      $format: 'number',
      value: { $state: `/data/printer/${field}` },
      options: { maximumFractionDigits: 0 },
    },
  },
  children: [],
})

const printer: Spec = {
  root: 'card',
  data: { printer: { connection: 'bench', resource: PRINT_STATUS } },
  elements: {
    card: {
      type: 'Card',
      props: { title: 'Printer' },
      children: ['state', 'progress', 'readings', 'controls'],
    },
    state: {
      type: 'Badge',
      props: {
        variant: 'secondary',
        text: { $state: '/data/printer/state' },
      },
      children: [],
    },
    progress: {
      type: 'Progress',
      props: {
        label: { $state: '/data/printer/file' },
        value: { $state: '/data/printer/progress' },
      },
      children: [],
    },
    readings: {
      type: 'Grid',
      props: { columns: 3 },
      children: ['nozzle', 'bed', 'left'],
    },
    nozzle: degrees('Nozzle', 'nozzle'),
    bed: degrees('Bed', 'bed'),
    left: {
      type: 'Stat',
      props: {
        label: 'Time left',
        value: {
          $format: 'duration',
          value: { $state: '/data/printer/secondsLeft' },
        },
      },
      children: [],
    },
    controls: {
      type: 'Stack',
      props: { direction: 'horizontal' },
      children: ['pause', 'resume', 'cancel'],
    },
    pause: {
      type: 'Button',
      props: { label: 'Pause', variant: 'outline' },
      visible: { $state: '/data/printer/state', eq: 'printing' },
      on: { press: call('mcp__bench__pause_print') },
      children: [],
    },
    resume: {
      type: 'Button',
      props: { label: 'Resume', variant: 'outline' },
      visible: { $state: '/data/printer/state', eq: 'paused' },
      on: { press: call('mcp__bench__resume_print') },
      children: [],
    },
    cancel: {
      type: 'Button',
      props: { label: 'Cancel print', variant: 'destructive' },
      on: { press: call('mcp__bench__cancel_print') },
      children: [],
    },
  },
}

const shopping: Spec = {
  root: 'card',
  data: { list: { tool: 'mcp__shopping__list_shopping', args: {} } },
  elements: {
    card: {
      type: 'Card',
      props: { title: 'Shopping list' },
      children: ['list', 'add'],
    },
    list: {
      type: 'Stack',
      props: { gap: 'md' },
      repeat: { statePath: '/data/list', key: 'id' },
      children: ['item'],
    },
    item: {
      type: 'Checkbox',
      props: {
        label: { $item: 'name' },
        description: { $item: 'amount' },
        checked: { $item: 'bought' },
      },
      on: {
        change: call('mcp__shopping__set_shopping_item_bought', {
          id: { $item: 'id' },
          bought: { $value: true },
        }),
      },
      children: [],
    },
    add: {
      type: 'TextInput',
      props: { label: 'Add an item', submitLabel: 'Add' },
      on: {
        submit: call('mcp__shopping__add_shopping_item', {
          name: { $value: true },
        }),
      },
      children: [],
    },
  },
}

/** What the person last asked for a card of. */
const asked = ({ messages }: TranscriptContext) => {
  const from = '[Message from '
  const message = messages.findLast(
    (message) =>
      message.role === 'user' && textOf(message.content).includes(from),
  )
  // Notes, such as recall's, can come with it.
  const text = textOf(message?.content).split(from).at(-1)!.toLowerCase()
  return text.includes('print')
    ? 'printer'
    : text.includes('shop')
      ? 'shopping'
      : 'living room'
}

const use = (name: string, args: object) =>
  fauxAssistantMessage(fauxToolCall(name, args as JsonObject), {
    stopReason: 'toolUse',
  })

export const card: Scenario = {
  start: (context) =>
    offeredTools(context).includes(SHOW_CARD)
      ? use(CARD_GUIDE, { about: asked(context) })
      : fauxAssistantMessage(
          'I can’t make cards: switch Cards on in my settings.',
        ),
  replies: {
    [CARD_GUIDE]: (guide, context) => {
      const about = asked(context)
      const webhook = /"webhook":"([^"]+)"/.exec(guide)?.[1] ?? ''
      return use(
        SHOW_CARD,
        about === 'printer'
          ? printer
          : about === 'shopping'
            ? shopping
            : room(webhook),
      )
    },
    [SHOW_CARD]: (output) =>
      fauxAssistantMessage(
        output.startsWith('The card is shown') ? 'Here you go.' : output,
      ),
  },
}
