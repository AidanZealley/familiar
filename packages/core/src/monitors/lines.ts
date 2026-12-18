import type { JsonValue } from '@earendil-works/chord/json'
import type { LatestValue } from './webhooks.ts'

/** How much of each value is shown when a webhook tells of several things. */
const ONE_OF_MANY = 300

/** `value` as JSON, cut to `length`. */
export const preview = (value: JsonValue | undefined, length: number) => {
  if (value === undefined) {
    return 'unknown'
  }
  const json = JSON.stringify(value)
  return json.length > length ? `${json.slice(0, length)}…` : json
}

/** Whether a text mentions any word of `find`, case aside. */
const mentions = (find: string) => {
  const words = find
    .toLowerCase()
    .split(/\W+/)
    .filter((word) => word.length > 2)
  return (text: string) => {
    const lower = text.toLowerCase()
    return words.some((word) => lower.includes(word))
  }
}

/** How many lines around each that mentions a word `linesAbout` keeps. */
const AROUND = 2

/**
 * The lines of `text` that mention any word of `find`, each with `AROUND`
 * lines either side; empty when none does.
 */
export const linesAbout = (text: string, find: string) => {
  const mentioned = mentions(find)
  const lines = text.split('\n')
  const kept = new Set<number>()
  lines.forEach((line, index) => {
    if (mentioned(line)) {
      for (let near = index - AROUND; near <= index + AROUND; near++) {
        kept.add(near)
      }
    }
  })
  let last = -1
  const out: string[] = []
  for (const index of [...kept]
    .filter((i) => i >= 0 && i < lines.length)
    .sort((a, b) => a - b)) {
    if (last >= 0 && index > last + 1) {
      out.push('…')
    }
    out.push(lines[index]!)
    last = index
  }
  return out.join('\n')
}

/**
 * A webhook's latest values as a model reads them: a line for each subject,
 * those that mention a word of `about` first, as many as fit in `length`
 * characters. With `only`, the others are left out; empty when none fits.
 */
export function valueLines(
  values: readonly LatestValue[],
  length: number,
  about = '',
  only = false,
) {
  const mentioned = mentions(about)
  const lines = values.map(
    ({ subject, value }) =>
      `${subject === undefined ? '' : `subject ${JSON.stringify(subject)}: `}${preview(value, values.length === 1 ? length : ONE_OF_MANY)}`,
  )
  const found = lines.filter(mentioned)
  const wanted = only
    ? found
    : [...found, ...lines.filter((line) => !mentioned(line))]
  const shown: string[] = []
  let left = length
  for (const line of wanted) {
    if (shown.length && line.length > left) {
      break
    }
    shown.push(line)
    left -= line.length
  }
  const more = wanted.length - shown.length
  return [
    ...shown,
    ...(more ? [`… and ${more} more: look for one with find.`] : []),
  ].join('\n')
}
