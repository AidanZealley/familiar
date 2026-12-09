/** A `YYYY-MM-DD` date at local noon, so no time zone moves it a day. */
export const localDate = (date: string) => new Date(`${date}T12:00:00`)

const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
})
const dayYearFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const weekdayDayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})

/** A short date, with the year only when it isn't this year. */
const formatDay = (date: Date) =>
  date.getFullYear() === new Date().getFullYear()
    ? dayFormat.format(date)
    : dayYearFormat.format(date)

/** A `YYYY-MM-DD` day, such as a fact's `since`: `7 Jan`. */
export const formatDate = (day: string) => formatDay(localDate(day))

export const formatTime = (ms: number) => timeFormat.format(ms)

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** A day near now: `Yesterday`, `Today`, `Tomorrow`, or `Tue 7 Jan`. */
export const formatRelativeDay = (ms: number) => {
  const days = Math.round(
    (startOfDay(ms) - startOfDay(Date.now())) / 86_400_000,
  )
  if (days === -1) {
    return 'Yesterday'
  }
  if (days === 0) {
    return 'Today'
  }
  if (days === 1) {
    return 'Tomorrow'
  }
  return weekdayDayFormat.format(ms)
}

const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' })

/**
 * When something last happened, as a list shows it: `14:05` today, then
 * `Yesterday`, a weekday within the week, and a date before that.
 */
export const formatLatest = (ms: number) => {
  const days = Math.round(
    (startOfDay(Date.now()) - startOfDay(ms)) / 86_400_000,
  )
  if (days <= 0) {
    return formatTime(ms)
  }
  if (days === 1) {
    return 'Yesterday'
  }
  return days < 7 ? weekdayFormat.format(ms) : formatDay(new Date(ms))
}

const weekdays = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

const ordinal = (n: number) =>
  n % 100 >= 11 && n % 100 <= 13
    ? `${n}th`
    : `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`

/**
 * A schedule's cron repeat in words: `0 7 * * 1-5` is `Weekdays at 07:00`.
 * Shapes Familiar rarely makes fall back to `Repeats`.
 */
export const formatRepeat = (cron: string) => {
  const [minute = '', hour = '', date = '', month, weekday = ''] = cron
    .trim()
    .split(/\s+/)
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || month !== '*') {
    return 'Repeats'
  }
  const at = `at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (date === '*') {
    if (weekday === '*') {
      return `Every day ${at}`
    }
    if (weekday === '1-5') {
      return `Weekdays ${at}`
    }
    if (weekday === '0,6' || weekday === '6,0') {
      return `Weekends ${at}`
    }
    if (/^[0-7](,[0-7])*$/.test(weekday)) {
      const names = weekday.split(',').map((day) => weekdays[Number(day) % 7]!)
      return names.length === 1
        ? `Every ${names[0]} ${at}`
        : `${names.map((name) => name.slice(0, 3)).join(', ')} ${at}`
    }
  }
  if (/^\d+$/.test(date) && weekday === '*') {
    return `Monthly on the ${ordinal(Number(date))} ${at}`
  }
  return 'Repeats'
}

const relativeFormat = new Intl.RelativeTimeFormat(undefined, {
  numeric: 'auto',
})
const relativeUnits = [
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
] as const

/** When something happened, from now: `just now`, `5 minutes ago`, `yesterday`. */
export const formatAgo = (ms: number) => {
  const seconds = (ms - Date.now()) / 1000
  for (const [unit, size] of relativeUnits) {
    if (Math.abs(seconds) >= size) {
      return relativeFormat.format(Math.round(seconds / size), unit)
    }
  }
  return 'just now'
}

const byteUnits = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']

/** A size, such as memory or disk: `512 MB`, `1.5 GB`, in units of 1024. */
export const formatBytes = (bytes: number) => {
  const power = Math.min(
    Math.max(Math.floor(Math.log(bytes) / Math.log(1024)), 0),
    byteUnits.length - 1,
  )
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: byteUnits[power],
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(bytes / 1024 ** power)
}

const compactFormat = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
})

/** An estimated token count, as a sentence says it: `about 20K tokens`. */
export const formatTokens = (tokens: number) =>
  `about ${compactFormat.format(tokens)} tokens`

/** A count of tokens, requests and the like, short: `84K`, `1.2M`. */
export const formatCompact = (count: number) => compactFormat.format(count)

const usdWhole = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})
const usdCents = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
})
const usdMills = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 3,
})

/**
 * Money from a model's catalogue price: whole dollars from $100, cents from
 * 10 cents, then to the tenth of a cent. Under that it reads `<$0.001`.
 */
export const formatUsd = (dollars: number) => {
  if (dollars >= 100) {
    return usdWhole.format(dollars)
  }
  if (dollars >= 0.0995) {
    return usdCents.format(dollars)
  }
  return dollars > 0 && dollars < 0.0005 ? '<$0.001' : usdMills.format(dollars)
}

const percentFormat = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 0,
})

/** A share, `0.93` as `93%`. */
export const formatPercent = (share: number) => percentFormat.format(share)

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

/** A moment, `7 Dec, 14:05`. */
export const formatDateTime = (ms: number) => dateTimeFormat.format(ms)

/** A moment as a date, `7 Dec`. */
export const formatDayAt = (ms: number) => formatDay(new Date(ms))

/**
 * An axis' dollars, all to the same digits so its ticks line up: whole
 * dollars from 10, cents from 10 cents, else mills. `top` is its largest.
 */
export const formatUsdAxis = (top: number) => {
  const digits = top >= 10 ? 0 : top >= 0.1 ? 2 : 3
  const format = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return (dollars: number) => format.format(dollars)
}
