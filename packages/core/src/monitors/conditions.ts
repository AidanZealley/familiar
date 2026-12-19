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

/** Names read by a condition, optionally limited to tests of a change. */
export function signalsIn(condition: Condition, only?: 'changed'): string[] {
  if ('all' in condition || 'any' in condition) {
    const parts = 'all' in condition ? condition.all : condition.any
    return parts.flatMap((part) => signalsIn(part, only))
  }
  if ('not' in condition) {
    return signalsIn(condition.not, only)
  }
  return only === 'changed' && !('changed' in condition)
    ? []
    : [condition.signal]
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

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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
