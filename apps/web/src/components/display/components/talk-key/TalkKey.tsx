import { MicrophoneIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import type { TalkKeyProps } from './types'

/**
 * Speaks to the Familiar on the page without a wake word, and says below how
 * that's going. A TV has none, nor a room where nothing can listen.
 */
export const TalkKey = ({ talk, narrow = false, className }: TalkKeyProps) => {
  const { touch } = useStage()
  return (
    touch &&
    talk && (
      <div
        className={cn(
          'relative w-[96px] shrink-0 border-l border-(--divider)',
          className,
        )}
      >
        <PageKey
          label="Talk"
          onClick={talk.onTalk}
          disabled={talk.state === 'starting'}
          className="size-full"
        >
          <MicrophoneIcon
            weight={talk.state === 'listening' ? 'fill' : 'regular'}
          />
        </PageKey>
        <p
          role="status"
          className={cn(
            'absolute top-full right-0 z-10 w-max bg-(--ink) px-4 py-2 text-[20px] leading-snug text-(--paper) empty:hidden',
            narrow ? 'max-w-[192px]' : 'max-w-[480px]',
          )}
        >
          {talk.words}
        </p>
      </div>
    )
  )
}
