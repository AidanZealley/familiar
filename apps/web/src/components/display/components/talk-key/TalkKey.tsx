import { MicrophoneIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import { PageKey } from '../page-key'
import { PixelBars } from '../pixel-bars'
import { useStage } from '../stage/size'
import type { TalkKeyProps } from './types'

/**
 * Speaks to the Familiar on the page without a wake word, and shows that
 * something's listening in place of its microphone. A TV has none, nor a room
 * where nothing can listen.
 */
export const TalkKey = ({ talk, className }: TalkKeyProps) => {
  const { touch } = useStage()
  return (
    touch &&
    talk && (
      <div
        className={cn(
          'w-[72px] shrink-0 border-l border-(--divider)',
          className,
        )}
      >
        <PageKey
          label="Talk"
          onClick={talk.onTalk}
          disabled={talk.state === 'starting'}
          className="size-full disabled:opacity-100"
        >
          {talk.state === 'starting' ? (
            <PixelBars motion="hop" count={4} />
          ) : talk.state === 'listening' ? (
            <PixelBars motion="level" count={4} />
          ) : (
            <MicrophoneIcon />
          )}
        </PageKey>
        <p role="status" className="sr-only">
          {talk.state === 'starting' && 'Starting…'}
          {talk.state === 'listening' && 'Listening'}
        </p>
      </div>
    )
  )
}
