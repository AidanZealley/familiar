import type { TranscriptItem } from '@familiar-ai/client'
// Relative, so the test runner finds it without the app's `@` alias.
import { formatRelativeDay } from '../../../../lib/format'

/** The first item of a run of one Familiar's replies, and how the run stands. */
export type RunHead = {
  /** When the run's last reply was written, once the run has finished. */
  time?: number
  /** The run's first item. */
  first: string
  /** The run's last item, under which a DM shows the time. */
  last: string
  /** Whether it says anything, rather than only calling tools. */
  says: boolean
}

type Turn = Extract<TranscriptItem, { type: 'reply' }>

const quiet = (item: Turn) => item.quiet === true

/**
 * Each run of one Familiar's turn items in a row, by its first item's ID. A
 * turn often takes several replies, one calling tools and one answering, so
 * the portrait, name and time show once, at the top of the run, with the time
 * the run finished. A Familiar staying quiet is a run of its own.
 */
export const replyRuns = (items: readonly TranscriptItem[]) => {
  const heads = new Map<string, RunHead>()
  let head: Turn | undefined
  let last: Turn | undefined
  let says = false
  const close = () => {
    if (head && last) {
      heads.set(head.id, {
        first: head.id,
        last: last.id,
        says,
        ...(last.at !== undefined && { time: last.at }),
      })
    }
    head = last = undefined
    says = false
  }
  for (const item of items) {
    if (item.type !== 'reply') {
      close()
    } else if (
      last &&
      last.familiar === item.familiar &&
      quiet(last) === quiet(item)
    ) {
      last = item
      says ||= item.text !== ''
    } else {
      close()
      head = last = item
      says = item.text !== ''
    }
  }
  close()
  return heads
}

const timeOf = (item: TranscriptItem) =>
  item.type === 'scheduled'
    ? item.due
    : item.type === 'gap'
      ? undefined
      : item.at

/** Items that start a new day, with the day: `Today`, or `Tue 7 Jan`. */
export const dayStarts = (items: readonly TranscriptItem[]) => {
  const starts = new Map<string, string>()
  let previous: string | undefined
  for (const item of items) {
    const time = timeOf(item)
    if (time === undefined) {
      continue
    }
    const day = formatRelativeDay(time)
    if (day !== previous) {
      starts.set(item.id, day)
    }
    previous = day
  }
  return starts
}
