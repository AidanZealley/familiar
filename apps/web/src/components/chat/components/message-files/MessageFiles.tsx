import { cn } from 'cn'
import { MessageFile } from './components/message-file'
import type { MessageFilesProps } from './types'

/** A message or reply's files, above its words, each to download. */
export const MessageFiles = ({ files, align = 'start' }: MessageFilesProps) => (
  <ul
    aria-label="Files"
    className={cn(
      'flex max-w-[min(80%,24rem)] flex-col gap-1',
      align === 'end' ? 'items-end' : 'items-start',
    )}
  >
    {files.map((file) => (
      <li key={file.id} className="max-w-full">
        <MessageFile file={file} />
      </li>
    ))}
  </ul>
)
