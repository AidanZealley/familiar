import { FileLabel } from '../file-label'
import type { MessageFilesProps } from './types'

/** A message's files, above its words, for its Familiars to collect. */
export const MessageFiles = ({ files }: MessageFilesProps) => (
  <ul
    aria-label="Files"
    className="flex max-w-[min(80%,24rem)] flex-col items-end gap-1"
  >
    {files.map(({ id, name, size }) => (
      <li key={id} className="max-w-full">
        <FileLabel name={name} size={size} />
      </li>
    ))}
  </ul>
)
