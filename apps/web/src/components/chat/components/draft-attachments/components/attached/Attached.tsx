import { WarningCircleIcon, XIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import { useStore } from 'zustand'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { isImage } from '@/lib/attachments'
import { outbox, type UploadState } from '@/lib/outbox'
import { FileLabel } from '../../../file-label'
import { AttachedImage } from '../attached-image'
import type { AttachedProps } from './types'

/** What a tile's upload is doing, in a few words: too small a tile to show them. */
const labelOf = (upload: UploadState | undefined) => {
  switch (upload?.status) {
    case 'uploading':
      return `Uploading ${Math.floor((100 * upload.loaded) / (upload.total || 1))}%`
    case 'preparing':
      return 'Preparing'
    case 'failed':
      return 'Upload failed, tap to retry'
    default:
      return undefined
  }
}

/**
 * One attached image or file, with how far its upload has got and a × if
 * it can be removed: dimmed with a bar along its foot while uploading, a
 * spinner while the daemon prepares it, and a warning once it has failed,
 * when a tap tries again.
 */
export const Attached = ({
  attachment: { id, file },
  index,
  onRetry,
  onRemove,
}: AttachedProps) => {
  const upload = useStore(outbox, (state) => state.uploads.get(id))
  const image = isImage(file)
  const name = image ? `Image ${index + 1}` : file.name
  const label = labelOf(upload)
  const failed = upload?.status === 'failed'

  return (
    <li
      className={cn('relative h-16 shrink-0', image ? 'w-16' : 'max-w-48')}
      title={label}
      aria-label={label ? `${name}, ${label}` : undefined}
    >
      <div
        className={cn(
          'flex h-full',
          upload?.status !== 'ready' && 'opacity-50',
        )}
      >
        {image ? (
          <AttachedImage file={file} alt={name} />
        ) : (
          <FileLabel name={name} size={file.size} />
        )}
      </div>
      {upload?.status === 'uploading' && (
        <span
          className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-foreground transition-transform"
          style={{
            transform: `scaleX(${upload.loaded / (upload.total || 1)})`,
          }}
        />
      )}
      {upload?.status === 'preparing' && (
        <span className="absolute inset-0 grid place-items-center">
          <HourglassSpinner className="size-4" />
        </span>
      )}
      {failed && (
        <button
          type="button"
          aria-label={`Retry ${name}`}
          disabled={!onRetry}
          onClick={onRetry}
          className="absolute inset-0 grid place-items-center text-destructive"
        >
          <WarningCircleIcon className="size-5" weight="fill" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center bg-foreground text-background ring-2 ring-background"
        >
          <XIcon className="size-2.5" weight="bold" />
        </button>
      )}
    </li>
  )
}
