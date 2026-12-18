import type { NoticeData } from '@familiar-ai/client'

/** `bed_temp` as words: `Bed temp`. */
const words = (name: string) => {
  const spaced = name.replace(/_+/g, ' ').trim()
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`
}

/**
 * What a notice's event was about, if it says, and its signal values on one
 * line: `printer.den · Bed temp 60 · Door unknown`.
 */
export const valuesLine = ({
  subject,
  values,
}: Pick<NoticeData, 'subject' | 'values'>) =>
  [
    ...(subject === undefined ? [] : [subject]),
    ...Object.entries(values).map(([name, value]) => {
      const shown =
        value === null
          ? 'unknown'
          : typeof value === 'string'
            ? value
            : JSON.stringify(value)
      return `${words(name)} ${shown}`
    }),
  ].join(' · ')
