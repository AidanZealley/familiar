import type { NoticeData } from '@familiar-ai/client'

/** `bed_temp` as words: `Bed temp`. */
const words = (name: string) => {
  const spaced = name.replace(/_+/g, ' ').trim()
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`
}

/** A notice's signal values on one line: `Bed temp 60 · Door unknown`. */
export const valuesLine = (values: NoticeData['values']) =>
  Object.entries(values)
    .map(([name, value]) => {
      const shown =
        value === null
          ? 'unknown'
          : typeof value === 'string'
            ? value
            : JSON.stringify(value)
      return `${words(name)} ${shown}`
    })
    .join(' · ')
