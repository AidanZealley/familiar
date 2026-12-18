import type { JsonValue } from '@earendil-works/chord/json'
import type { MonitorProblem } from './monitors.ts'

/**
 * Structured conditions, not a language: `all / any / not` over
 * `is / above / below / changed` against a monitor's named signals,
 * readable as a sentence and checked when a monitor is written.
 */
export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  /** The value equals this one exactly. */
  | { signal: string; is: JsonValue }
  /** A number, or a string of one as Home Assistant reports states. */
  | { signal: string; above: number }
  | { signal: string; below: number }
  /**
   * True only while evaluating the change that moved the value from one
   * known value to another, so it fires once per change.
   */
  | { signal: string; changed: true }

/** How large a condition may be, counting every node. */
export const CONDITION_NODES = 32

/** The signal names `condition` reads. */
export function signalsIn(condition: Condition): string[] {
  if ('all' in condition) {
    return condition.all.flatMap(signalsIn)
  }
  if ('any' in condition) {
    return condition.any.flatMap(signalsIn)
  }
  if ('not' in condition) {
    return signalsIn(condition.not)
  }
  return [condition.signal]
}

/**
 * `condition` as what it says, for telling one from another: each signal's
 * name replaced by `nameOf` it, and the parts of `all` and `any` sorted, as
 * their order means nothing.
 */
export function normalised(
  condition: Condition,
  nameOf: (name: string) => string,
): Condition {
  const each = (nodes: Condition[]) =>
    nodes
      .map((part) => {
        const node = normalised(part, nameOf)
        return { node, key: canonical(node) }
      })
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ node }) => node)
  if ('all' in condition) {
    return { all: each(condition.all) }
  }
  if ('any' in condition) {
    return { any: each(condition.any) }
  }
  if ('not' in condition) {
    return { not: normalised(condition.not, nameOf) }
  }
  return { ...condition, signal: nameOf(condition.signal) }
}

/** Whether `condition` uses `changed` anywhere. */
export const usesChanged = (condition: Condition): boolean =>
  'all' in condition
    ? condition.all.some(usesChanged)
    : 'any' in condition
      ? condition.any.some(usesChanged)
      : 'not' in condition
        ? usesChanged(condition.not)
        : 'changed' in condition

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Every way `value` isn't a condition over `names`, each at its place
 * under `at` (such as `trigger.when.all[0].above`); none if it is one.
 */
export function conditionProblems(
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

/**
 * The value at a dot path of object keys such as `data.state`; '' is the
 * whole. A path never picks a place in a list (see `monitorProblems`).
 */
export function pick(
  value: JsonValue | undefined,
  path: string,
  missing?: (parent: JsonValue, parts: string[], index: number) => void,
) {
  if (value === undefined || !path) {
    return value
  }
  const parts = path.split('.')
  let found: JsonValue = value
  for (const [index, part] of parts.entries()) {
    if (!isObject(found) || !Object.hasOwn(found, part)) {
      missing?.(found, parts, index)
      return undefined
    }
    found = found[part]!
  }
  return found
}

/** One string per JSON value, keys sorted, for comparing values. */
export const canonical = (value: JsonValue | undefined): string =>
  value === undefined
    ? 'undefined'
    : Array.isArray(value)
      ? `[${value.map(canonical).join(',')}]`
      : isObject(value)
        ? `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
            .join(',')}}`
        : JSON.stringify(value)

const numberOf = (value: JsonValue) =>
  typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() && Number.isFinite(+value)
      ? +value
      : undefined

/**
 * Whether `condition` holds, or undefined while any signal it reads is
 * unknown: unknown never decides anything. `changed` holds the names whose
 * change is being evaluated.
 */
export function evaluate(
  condition: Condition,
  valueOf: (name: string) => JsonValue | undefined,
  changed: ReadonlySet<string>,
): boolean | undefined {
  if (signalsIn(condition).some((name) => valueOf(name) === undefined)) {
    return undefined
  }
  const holds = (node: Condition): boolean => {
    if ('all' in node) {
      return node.all.every(holds)
    }
    if ('any' in node) {
      return node.any.some(holds)
    }
    if ('not' in node) {
      return !holds(node.not)
    }
    const value = valueOf(node.signal)!
    if ('is' in node) {
      return canonical(value) === canonical(node.is)
    }
    if ('changed' in node) {
      return changed.has(node.signal)
    }
    const number = numberOf(value)
    if (number === undefined) {
      return false
    }
    return 'above' in node ? number > node.above : number < node.below
  }
  return holds(condition)
}
