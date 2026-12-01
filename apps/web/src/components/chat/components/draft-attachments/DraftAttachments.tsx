import { cn } from 'cn'
import { Attached } from './components/attached'
import type { DraftAttachmentsProps } from './types'

/**
 * A draft's or a send's images and files, in a strip above its text, each
 * with how far its upload has got and a × if removable.
 */
export const DraftAttachments = ({
  attachments,
  onRetry,
  onRemove,
  className,
}: DraftAttachmentsProps) => (
  <ul
    aria-label="Attachments"
    className={cn(
      'flex w-full [scrollbar-width:none] gap-2.5 overflow-x-auto px-3 pt-3 pb-1',
      className,
    )}
  >
    {attachments.map((attachment, index) => (
      <Attached
        key={attachment.id}
        attachment={attachment}
        index={index}
        onRetry={onRetry && (() => onRetry(attachment))}
        onRemove={onRemove && (() => onRemove(attachment.id))}
      />
    ))}
  </ul>
)
