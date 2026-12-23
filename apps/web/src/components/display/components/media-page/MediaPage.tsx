import { cn } from 'cn'
import { plainText } from '@/lib/workspace'
import { pageStyle } from '../../page-style'
import { Figure } from '../figure'
import { HomeKey } from '../home-key'
import { MediaView } from '../media-view'
import { NameLine } from '../name-line'
import { useStage } from '../stage/size'
import { TalkKey } from '../talk-key'
import type { MediaPageProps } from './types'

/**
 * What a Familiar is showing, beside a column of it and its first words. A tap
 * on the column opens the whole message.
 */
export const MediaPage = ({
  character,
  mood,
  text,
  media,
  talk,
  onRead,
  onHome,
}: MediaPageProps) => {
  const { touch } = useStage()
  const { familiar, colours } = character
  const layout = 'flex min-h-0 flex-1 flex-col justify-between text-left'
  const column = (
    <>
      <div className="w-full px-4 pt-5">
        {talk?.failure ? (
          // There's no room for both.
          <p role="alert" className="text-[20px] leading-tight font-medium">
            {talk.failure}
          </p>
        ) : (
          <NameLine name={familiar.name} mood={mood} className="text-[20px]" />
        )}
        <p
          className={cn(
            'mt-3 text-[20px] leading-[1.25] wrap-break-word',
            touch ? 'line-clamp-5' : 'line-clamp-9',
          )}
        >
          {plainText(text)}
        </p>
      </div>
      <Figure
        character={character}
        size={192}
        talking={mood === 'replying'}
        centred
      />
    </>
  )

  return (
    <div className="flex h-full">
      <aside
        className="flex w-[192px] shrink-0 flex-col overflow-hidden"
        style={pageStyle(colours)}
      >
        {touch ? (
          <>
            <div className="mb-auto flex shrink-0">
              <HomeKey onClick={onHome} />
              <TalkKey talk={talk} className="border-b" />
            </div>
            <button
              aria-label="Read the whole message"
              onClick={onRead}
              className={cn(
                layout,
                'outline-none focus-visible:ring-4 focus-visible:ring-ring focus-visible:ring-inset active:opacity-70',
              )}
            >
              {column}
            </button>
          </>
        ) : (
          <div className={layout}>{column}</div>
        )}
      </aside>
      <div className="min-w-0 flex-1">
        <MediaView media={media} familiar={familiar} />
      </div>
    </div>
  )
}
