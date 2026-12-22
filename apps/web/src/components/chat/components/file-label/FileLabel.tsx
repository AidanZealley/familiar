import { FileIcon, FileXIcon } from '@phosphor-icons/react'
import { formatBytes } from '@/lib/format'
import type { FileLabelProps } from './types'

/** How much of a long name's end always shows: its extension says what it is. */
const END = 10

/** A file, attached or sent: its name and size, or that it's gone. */
export const FileLabel = ({ name, size, gone, action }: FileLabelProps) => {
  const Icon = gone ? FileXIcon : FileIcon
  return (
    <span
      title={name}
      className="flex min-w-0 items-center gap-2 bg-muted px-3 py-2 text-xs ring-1 ring-foreground/10"
    >
      <Icon className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex whitespace-pre">
          <span className="truncate">{name.slice(0, -END)}</span>
          <span className="shrink-0">{name.slice(-END)}</span>
        </span>
        <span className="block text-muted-foreground tabular-nums">
          {gone ? 'No longer kept' : size ? formatBytes(size) : 'Empty'}
        </span>
      </span>
      {action}
    </span>
  )
}
