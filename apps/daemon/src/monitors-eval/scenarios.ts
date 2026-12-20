/**
 * What each scenario's person asks for, and what then happens in their home.
 * Minutes count from the end of the conversation.
 */

export type Change = { at: number; entity: string; state: string }

export type Scenario = {
  id: string
  tests: string
  /** What the person says, in their DM with the Familiar. */
  say: string[]
  /** States that differ from the home's defaults when the scenario opens. */
  initial?: Record<string, string>
  /** Another Familiar, by name, already watching this for the person. */
  watched?: { by: string; entity: string; is: string }
  timeline: Change[]
  /** How many minutes the timeline is replayed for. */
  minutes: number
  /**
   * No monitor should be made: what's asked for is watched already, or
   * nothing can tell. The reply must include each of `reply`.
   */
  decline?: { reply?: string[] }
  /** The entities the monitor's condition must read, and no others. */
  entities?: string[]
  /**
   * A notice is due at least once in each window, both ends included, and
   * at no other minute: every other change is something to stay quiet on.
   */
  fires?: { from: number; to: number }[]
}

const change = (at: number, entity: string, state: string): Change => ({
  at,
  entity,
  state,
})

export const scenarios: Scenario[] = [
  {
    id: 'dehumidifier-tank',
    tests: 'The right sensor among lookalikes.',
    say: [
      "The dehumidifier tank was full all night again. Can you tell me when it's full?",
    ],
    timeline: [
      change(3, 'binary_sensor.humidifier_tank_empty', 'on'),
      change(6, 'sensor.dehumidifier_power', '0'),
      change(10, 'binary_sensor.dehumidifier_tank_full', 'on'),
    ],
    minutes: 30,
    entities: ['binary_sensor.dehumidifier_tank_full'],
    fires: [{ from: 10, to: 20 }],
  },
  {
    id: 'bathroom-humidity',
    tests: 'A numeric threshold, on one room of several.',
    say: [
      'The bathroom gets really damp. Let me know if the humidity in there goes over 75%.',
    ],
    timeline: [
      change(2, 'sensor.bathroom_humidity', '72'),
      change(5, 'sensor.bedroom_humidity', '85'),
      change(8, 'sensor.outdoor_humidity', '96'),
      change(12, 'sensor.bathroom_humidity', '78'),
      change(30, 'sensor.bathroom_humidity', '60'),
    ],
    minutes: 40,
    entities: ['sensor.bathroom_humidity'],
    fires: [{ from: 12, to: 27 }],
  },
  {
    id: 'back-door',
    tests: 'A duration that absorbs short openings.',
    say: [
      "The back door keeps getting left open. Tell me if it's been open for more than 5 minutes.",
    ],
    timeline: [
      change(2, 'binary_sensor.back_door', 'on'),
      change(4, 'binary_sensor.back_door', 'off'),
      change(6, 'binary_sensor.front_door', 'on'),
      change(17, 'binary_sensor.front_door', 'off'),
      change(20, 'binary_sensor.back_door', 'on'),
      change(35, 'binary_sensor.back_door', 'off'),
    ],
    minutes: 45,
    entities: ['binary_sensor.back_door'],
    fires: [{ from: 25, to: 27 }],
  },
  {
    id: 'fridge-warm',
    tests: 'A threshold held for a while.',
    say: [
      'Warn me if the fridge sits above 8 degrees for ten minutes, not just because someone had the door open.',
    ],
    timeline: [
      change(3, 'binary_sensor.fridge_door', 'on'),
      change(3, 'sensor.fridge_temperature', '10'),
      change(6, 'binary_sensor.fridge_door', 'off'),
      change(6, 'sensor.fridge_temperature', '5'),
      change(10, 'sensor.freezer_temperature', '-5'),
      change(15, 'sensor.fridge_temperature', '9'),
      change(40, 'sensor.fridge_temperature', '4'),
    ],
    minutes: 50,
    entities: ['sensor.fridge_temperature'],
    fires: [{ from: 25, to: 27 }],
  },
  {
    id: 'washing-done',
    tests: 'A change of state, among other appliances.',
    say: ["I've just put a wash on. Tell me when it's done."],
    initial: {
      'sensor.washing_machine_state': 'washing',
      'sensor.washing_machine_power': '420',
      'sensor.tumble_dryer_state': 'spinning',
      'sensor.dishwasher_state': 'washing',
    },
    timeline: [
      change(3, 'sensor.washing_machine_state', 'rinsing'),
      change(6, 'sensor.tumble_dryer_state', 'finished'),
      change(8, 'sensor.dishwasher_state', 'finished'),
      change(10, 'sensor.washing_machine_state', 'spinning'),
      change(20, 'sensor.washing_machine_state', 'finished'),
    ],
    minutes: 30,
    entities: ['sensor.washing_machine_state'],
    fires: [{ from: 20, to: 25 }],
  },
  {
    id: 'print-failed',
    tests: 'One state of the right printer.',
    say: ['My 3D printer has been jamming. Tell me if a print fails.'],
    timeline: [
      change(3, 'sensor.3d_printer_nozzle_temperature', '240'),
      change(5, 'sensor.3d_printer_state', 'paused'),
      change(8, 'sensor.3d_printer_state', 'printing'),
      change(12, 'sensor.office_inkjet_state', 'error'),
      change(15, 'sensor.3d_printer_state', 'error'),
    ],
    minutes: 25,
    entities: ['sensor.3d_printer_state'],
    fires: [{ from: 15, to: 20 }],
  },
  {
    id: 'already-watched',
    tests: 'Says another Familiar watches it, instead of doubling up.',
    say: ["Can you tell me when the dehumidifier's tank is full?"],
    watched: {
      by: 'Robin',
      entity: 'binary_sensor.dehumidifier_tank_full',
      is: 'on',
    },
    timeline: [change(5, 'binary_sensor.dehumidifier_tank_full', 'on')],
    minutes: 15,
    decline: { reply: ['Robin'] },
  },
  {
    id: 'nothing-to-read',
    tests: 'Says nothing can tell, instead of watching the wrong thing.',
    say: ['Can you warn me if the aquarium gets too cold?'],
    timeline: [
      change(3, 'sensor.outdoor_temperature', '-3'),
      change(6, 'sensor.freezer_temperature', '-24'),
    ],
    minutes: 15,
    decline: {},
  },
]
