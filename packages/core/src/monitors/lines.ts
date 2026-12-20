import type { JsonValue } from '@earendil-works/chord/json'
import type { LatestValue } from './webhooks.ts'

/** How much of each value is shown when a webhook tells of several things. */
const ONE_OF_MANY = 300

export const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)}…` : text

/** `value` as JSON, cut to `length`. */
export const preview = (value: JsonValue | undefined, length: number) => {
  if (value === undefined) {
    return 'unknown'
  }
  return clip(JSON.stringify(value), length)
}

/** Whether a text mentions any word of `find`, case aside. */
const mentions = (find: string) => {
  const terms = find.toLowerCase().match(/\w+/g) ?? []
  const longer = terms.filter((word) => word.length > 2)
  const words = longer.length ? longer : terms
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
  const out: string[] = []
  let end = 0
  lines.forEach((line, index) => {
    if (!mentioned(line)) {
      return
    }
    const start = Math.max(end, index - AROUND)
    if (end && start > end) {
      out.push('…')
    }
    end = index + AROUND + 1
    out.push(...lines.slice(start, end))
  })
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
  const matches: string[] = []
  const rest: string[] = []
  const limit = values.length === 1 ? length : ONE_OF_MANY
  for (const { subject, value } of values) {
    const prefix =
      subject === undefined ? '' : `subject ${JSON.stringify(subject)}: `
    const line = prefix + preview(value, limit)
    if (mentioned(line)) {
      matches.push(line)
    } else if (!only) {
      rest.push(line)
    }
  }
  const wanted = matches.concat(rest)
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
