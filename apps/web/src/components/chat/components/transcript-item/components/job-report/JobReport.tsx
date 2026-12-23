import { HammerIcon } from '@phosphor-icons/react'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { Activity } from '../../../activity'
import { MessageFiles } from '../../../message-files'
import { MessageImages } from '../../../message-images'
import type { JobReportProps } from './types'

const endings = {
  finished: 'Finished',
  limited: 'Ran out of steps',
  failed: 'Couldn’t finish',
  stopped: 'Stopped',
} as const

/**
 * That a background job ended, with what it made. Its Familiar tells people
 * about it in the reply that follows, so its own report is folded away.
 */
export const JobReport = ({
  report: { outcome, title, text, error, images, files },
}: JobReportProps) => {
  const label = `${endings[outcome]}: ${title}`
  const detail = [error, text].filter(Boolean).join('\n\n')

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {detail ? (
        <Activity
          icon={<HammerIcon />}
          label={label}
          failed={outcome === 'failed'}
        >
          <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">
            {detail}
          </p>
        </Activity>
      ) : (
        <Marker>
          <MarkerIcon>
            <HammerIcon />
          </MarkerIcon>
          <MarkerContent>{label}</MarkerContent>
        </Marker>
      )}
      {images && <MessageImages images={images} />}
      {files && <MessageFiles files={files} />}
    </div>
  )
}
