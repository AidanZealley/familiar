import { FileIcon } from '@phosphor-icons/react'
import { formatBytes } from '@/lib/format'
import type { FileLabelProps } from './types'

/** A file, attached or sent: its name and size. */
export const FileLabel = ({ name, size }: FileLabelProps) => (
  <span
    title={name}
    className="flex min-w-0 items-center gap-2 bg-muted px-3 py-2 text-xs ring-1 ring-foreground/10"
  >
    <FileIcon className="size-5 shrink-0 text-muted-foreground" />
    <span className="min-w-0">
      <span className="block truncate">{name}</span>
      <span className="block text-muted-foreground tabular-nums">
        {size ? formatBytes(size) : 'Empty'}
      </span>
    </span>
  </span>
)
