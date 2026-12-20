import { isObject, signalsIn } from './conditions.ts'
import {
  followUpProblem,
  MONITOR_LIMITS,
  PROACTIVITY,
  TAGS,
  type EventTrigger,
  type MonitorProblem,
  type NewMonitor,
  type StateTrigger,
  type Trigger,
} from './monitors.ts'

/** How large a condition may be, counting every node. */
const CONDITION_NODES = 32

const SIGNAL_NAME = /^[a-z][a-z0-9_]{0,31}$/

const text = (value: unknown, length: number) =>
  typeof value === 'string' && !!value.trim() && value.length <= length

function refProblems(name: string, ref: unknown): MonitorProblem[] {
  const at = `signals.${name}`
  if (!isObject(ref) || typeof ref.path !== 'string') {
    return [
      {
        code: 'shape',
        path: `${at}.path`,
        message: "Give a path ('' for the whole value).",
      },
    ]
  }
  const problems: MonitorProblem[] = []
  if (ref.path.length > MONITOR_LIMITS.path) {
    problems.push({
      code: 'limit',
      path: `${at}.path`,
      message: `Keep a path to ${MONITOR_LIMITS.path} characters.`,
    })
  }
  // A list's order changes as things are added, so a position can come to
  // mean another thing without anyone noticing.
  if (ref.path.split('.').some((part) => /^\d+$/.test(part))) {
    problems.push({
      code: 'list_index',
      path: `${at}.path`,
      message:
        'It picks a place in a list, which can come to mean something else. Read a value that names the one thing instead.',
    })
  }
  const webhook =
    typeof ref.webhook === 'string' &&
    (ref.subject === undefined || typeof ref.subject === 'string') &&
    !('resource' in ref)
  const subscribed =
    typeof ref.resource === 'string' &&
    typeof ref.connection === 'string' &&
    !('webhook' in ref)
  if (!webhook && !subscribed) {
    problems.push({
      code: 'shape',
      path: at,
      message:
        'A signal is { webhook, subject?, path } or { connection, resource, path }.',
    })
  }
  return problems
}

/**
 * Every way `value` isn't a condition over `names`, each at its place
 * under `at` (such as `trigger.when.all[0].above`); none if it is one.
 */
function conditionProblems(
  value: unknown,
  names: ReadonlySet<string>,
  at: string,
): MonitorProblem[] {
  const problems: MonitorProblem[] = []
  let nodes = 0
  const check = (node: unknown, path: string) => {
    if (++nodes > CONDITION_NODES) {
      if (nodes === CONDITION_NODES + 1) {
        problems.push({
          code: 'limit',
          path: at,
          message: `Keep a condition to ${CONDITION_NODES} parts.`,
        })
      }
      return
    }
    if (!isObject(node)) {
      problems.push({
        code: 'shape',
        path,
        message: 'A condition is an object.',
      })
      return
    }
    const keys = Object.keys(node)
    if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any')) {
      const key = keys[0]
      const list = node[key]
      if (!Array.isArray(list) || list.length === 0) {
        problems.push({
          code: 'shape',
          path: `${path}.${key}`,
          message: `${key} takes a list of conditions.`,
        })
        return
      }
      list.forEach((item, index) => check(item, `${path}.${key}[${index}]`))
      return
    }
    if (keys.length === 1 && keys[0] === 'not') {
      check(node.not, `${path}.not`)
      return
    }
    const test = keys.filter((key) => key !== 'signal')
    if (keys.length !== 2 || test.length !== 1) {
      problems.push({
        code: 'shape',
        path,
        message: `A condition is {all:[…]}, {any:[…]}, {not:…} or a test { signal, is | above | below | changed }.${keyedBySignal(node, names)}`,
      })
      return
    }
    if (typeof node.signal !== 'string' || !names.has(node.signal)) {
      problems.push({
        code: 'unknown_signal',
        path: `${path}.signal`,
        message: `${String(node.signal)} is not one of this monitor's signals.`,
      })
    }
    const [kind] = test as [string]
    const operand = node[kind]
    const wrong = (message: string) =>
      problems.push({ code: 'shape', path: `${path}.${kind}`, message })
    switch (kind) {
      case 'is':
        if (operand === undefined) {
          wrong('is takes a value.')
        }
        return
      case 'above':
      case 'below':
        if (typeof operand !== 'number' || !Number.isFinite(operand)) {
          wrong(`${kind} takes a number.`)
        }
        return
      case 'changed':
        if (operand !== true) {
          wrong('changed takes true.')
        }
        return
      default:
        wrong(`${kind} is not a test: use is, above, below or changed.`)
    }
  }
  check(value, at)
  return problems
}

/**
 * For a condition keyed by a signal's name, such as `{ washing: "finished" }`,
 * the test it meant, written out: "" for any other shape.
 */
function keyedBySignal(
  node: Record<string, unknown>,
  names: ReadonlySet<string>,
) {
  const keys = Object.keys(node)
  const [name] = keys
  if (keys.length !== 1 || !names.has(name!)) {
    return ''
  }
  const inner = node[name!]
  // A test inside it already, or a value it should equal.
  const meant = isObject(inner)
    ? { ...inner, signal: name! }
    : { signal: name!, is: inner }
  return ` Name the signal inside the test, not as its key: ${JSON.stringify(meant)}.`
}

/** Every way `trigger` isn't one over `known` signal names. */
function triggerProblems(
  trigger: unknown,
  known: ReadonlySet<string>,
): MonitorProblem[] {
  if (!isObject(trigger)) {
    return [
      { code: 'shape', path: 'trigger', message: 'Give a state or an event.' },
    ]
  }
  if (trigger.kind === 'event') {
    const { on, match } = trigger as EventTrigger
    const problems: MonitorProblem[] = []
    if (
      !isObject(on) ||
      typeof on.webhook !== 'string' ||
      (on.subject !== undefined && typeof on.subject !== 'string')
    ) {
      problems.push({
        code: 'shape',
        path: 'trigger.on',
        message:
          'An event is on { webhook, subject? }: only webhooks send them.',
      })
    }
    if (match !== undefined) {
      const wrong = conditionProblems(match, known, 'trigger.match')
      problems.push(...wrong)
      if (!wrong.length && signalsIn(match, 'changed').length) {
        problems.push({
          code: 'conflict',
          path: 'trigger.match',
          message:
            'An event is a message on its own, so nothing in it has changed: test its values, or watch a state.',
        })
      }
    }
    return problems
  }
  if (trigger.kind !== 'state') {
    return [
      {
        code: 'shape',
        path: 'trigger.kind',
        message: 'kind is state or event.',
      },
    ]
  }
  const { when, for: lasting, resolved } = trigger as StateTrigger
  const problems = conditionProblems(when, known, 'trigger.when')
  if (
    lasting !== undefined &&
    (!Number.isSafeInteger(lasting) ||
      lasting < 0 ||
      lasting > MONITOR_LIMITS.for)
  ) {
    problems.push({
      code: 'limit',
      path: 'trigger.for',
      message: 'A whole number of ms, at most a week.',
    })
  } else if (lasting && !problems.length && signalsIn(when, 'changed').length) {
    problems.push({
      code: 'conflict',
      path: 'trigger.for',
      message:
        "changed holds only at the moment of a change, so it can't hold for a while: omit the duration.",
    })
  }
  if (resolved !== undefined) {
    problems.push(...conditionProblems(resolved, known, 'trigger.resolved'))
  }
  return problems
}

/** The signal names `trigger` reads to fire or resolve. */
const triggerSignals = (trigger: Trigger) =>
  (trigger.kind === 'state'
    ? [trigger.when, trigger.resolved]
    : [trigger.match]
  ).flatMap((condition) => (condition ? signalsIn(condition) : []))

/**
 * Every way `monitor` can't be written as it is, from its own fields;
 * none if it can. What depends on the workspace is checked in `addMonitor`.
 */
export function monitorProblems(monitor: NewMonitor): MonitorProblem[] {
  const { signals, trigger, notice, people } = monitor
  const problems: MonitorProblem[] = []
  const add = (code: MonitorProblem['code'], path: string, message: string) =>
    problems.push({ code, path, message })

  const names = isObject(signals) ? Object.keys(signals) : []
  if (!isObject(signals)) {
    add('shape', 'signals', 'Give the signals it reads, by name.')
  } else if (names.length > MONITOR_LIMITS.signals) {
    add('limit', 'signals', `Give at most ${MONITOR_LIMITS.signals}.`)
  }
  for (const name of names) {
    if (!SIGNAL_NAME.test(name)) {
      add(
        'name',
        `signals.${name}`,
        'Name signals in lower case, such as tank_level.',
      )
    } else {
      problems.push(...refProblems(name, signals[name]))
    }
  }
  const known = new Set(names)
  const unfit = triggerProblems(trigger, known)
  problems.push(...unfit)
  const context = monitor.context ?? []
  if (!Array.isArray(context)) {
    add('shape', 'context', 'List names from signals.')
  } else {
    // Context is only read to judge a notice, never to fire or resolve one.
    const conditions = new Set(unfit.length ? [] : triggerSignals(trigger))
    context.forEach((name, index) => {
      if (!known.has(name)) {
        add(
          'unknown_signal',
          `context[${index}]`,
          `${String(name)} is not one of this monitor's signals.`,
        )
      } else if (conditions.has(name)) {
        add(
          'conflict',
          `context[${index}]`,
          `${name} is in the trigger, so it can't be context too: context is only read to judge the notice.`,
        )
      }
    })
  }
  if (!isObject(notice)) {
    add('shape', 'notice', 'A notice is { title, text }.')
  } else {
    if (!text(notice.title, MONITOR_LIMITS.title)) {
      add(
        'shape',
        'notice.title',
        `Give a title of at most ${MONITOR_LIMITS.title} characters.`,
      )
    }
    if (!text(notice.text, MONITOR_LIMITS.text)) {
      add(
        'shape',
        'notice.text',
        `Give text of at most ${MONITOR_LIMITS.text} characters.`,
      )
    }
  }
  const actions = monitor.actions ?? []
  if (!Array.isArray(actions) || actions.length > MONITOR_LIMITS.actions) {
    add('limit', 'actions', `Give at most ${MONITOR_LIMITS.actions} actions.`)
  } else {
    actions.forEach((action, index) => {
      if (
        !isObject(action) ||
        !text(action.label, MONITOR_LIMITS.label) ||
        (action.done !== undefined &&
          !text(action.done, MONITOR_LIMITS.label)) ||
        typeof action.tool !== 'string' ||
        !isObject(action.args)
      ) {
        add(
          'shape',
          `actions[${index}]`,
          `An action is { label, done?, tool, args }, labels of at most ${MONITOR_LIMITS.label} characters.`,
        )
      }
    })
  }
  const { picture } = monitor
  if (
    picture !== undefined &&
    (!isObject(picture) ||
      typeof picture.tool !== 'string' ||
      !isObject(picture.args))
  ) {
    add(
      'shape',
      'picture',
      'A picture is { tool, args }: a read-only tool that returns an image.',
    )
  }
  if (!PROACTIVITY.includes(monitor.proactivity)) {
    add('shape', 'proactivity', `One of ${PROACTIVITY.join(', ')}.`)
  } else {
    const problem = followUpProblem(monitor, monitor.proactivity)
    if (problem) {
      add('conflict', 'proactivity', problem)
    }
  }
  const { ends } = monitor
  if (
    ends !== undefined &&
    ends !== 'first' &&
    !(Number.isSafeInteger(ends) && ends > 0)
  ) {
    add('shape', 'ends', "'first', or a time in ms since the epoch.")
  }
  const tags = monitor.tags ?? []
  if (!Array.isArray(tags) || tags.some((tag) => !TAGS.includes(tag))) {
    add('shape', 'tags', `Tags come from ${TAGS.join(', ')}.`)
  }
  if (
    !Array.isArray(people) ||
    people.length === 0 ||
    people.length > MONITOR_LIMITS.people ||
    people.some((person) => typeof person !== 'string' || !person)
  ) {
    add('shape', 'people', 'Name the people it is for, by ID.')
  }
  return problems
}
