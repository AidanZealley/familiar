import type { JsonValue } from '@earendil-works/chord/json'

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

/** Whether `condition` uses `changed` anywhere. */
export const usesChanged = (condition: Condition): boolean =>
  'all' in condition
    ? condition.all.some(usesChanged)
    : 'any' in condition
      ? condition.any.some(usesChanged)
      : 'not' in condition
        ? usesChanged(condition.not)
        : 'changed' in condition

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Why `value` isn't a condition over `names`, in words a model can act
 * on; undefined if it is one.
 */
export function conditionProblem(
  value: unknown,
  names: ReadonlySet<string>,
): string | undefined {
  let nodes = 0
  const check = (node: unknown): string | undefined => {
    if (++nodes > CONDITION_NODES) {
      return `Keep a condition to ${CONDITION_NODES} parts.`
    }
    if (!isObject(node)) {
      return 'A condition is an object.'
    }
    const keys = Object.keys(node)
    if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any')) {
      const list = node[keys[0]]
      if (!Array.isArray(list) || list.length === 0) {
        return `${keys[0]} takes a list of conditions.`
      }
      for (const item of list) {
        const problem = check(item)
        if (problem) {
          return problem
        }
      }
      return undefined
    }
    if (keys.length === 1 && keys[0] === 'not') {
      return check(node.not)
    }
    const test = keys.filter((key) => key !== 'signal')
    if (keys.length !== 2 || test.length !== 1) {
      return 'A test is { signal, is | above | below | changed }.'
    }
    if (typeof node.signal !== 'string' || !names.has(node.signal)) {
      return `${String(node.signal)} is not one of this monitor's signals.`
    }
    const [kind] = test as [string]
    const operand = node[kind]
    switch (kind) {
      case 'is':
        return operand === undefined ? 'is takes a value.' : undefined
      case 'above':
      case 'below':
        return typeof operand === 'number' && Number.isFinite(operand)
          ? undefined
          : `${kind} takes a number.`
      case 'changed':
        return operand === true ? undefined : 'changed takes true.'
      default:
        return `${kind} is not a test: use is, above, below or changed.`
    }
  }
  return check(value)
}

/** The value at a dot path such as `data.state` or `items.0.name`; '' is the whole. */
export function pick(value: JsonValue | undefined, path: string) {
  let found: JsonValue | undefined = value
  for (const part of path ? path.split('.') : []) {
    if (Array.isArray(found) && /^\d+$/.test(part)) {
      found = found[Number(part)]
    } else if (isObject(found) && Object.hasOwn(found, part)) {
      found = found[part]
    } else {
      return undefined
    }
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
