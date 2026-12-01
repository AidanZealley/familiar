import { cn } from 'cn'
import { shortName } from '@/lib/models'
import type { ModelNameProps } from './types'

/**
 * Where a name may be cut: before its first later word with a number, its
 * version, else before its last word.
 */
const cutName = (name: string) => {
  const [, start, end] =
    name.match(/^(\S+.*?)(\s\S*\d.*)$/) ?? name.match(/^(.*)(\s\S+)$/) ?? []
  return { start: start ?? name, end }
}

/**
 * A model's name on one line. Short of room, it's cut in the middle, keeping
 * its version whole; only once that alone doesn't fit is it cut too.
 */
export const ModelName = ({ model, className }: ModelNameProps) => {
  const name = shortName(model)
  const { start, end } = cutName(name)
  return (
    <span className={cn('flex min-w-0', className)} title={name}>
      <span className="min-w-[2ch] shrink-9999 truncate whitespace-pre">
        {start}
      </span>
      {end && <span className="truncate whitespace-pre">{end}</span>}
    </span>
  )
}
