import { AppWindowIcon, HouseIcon } from '@phosphor-icons/react'
import { pageStyle } from '../../page-style'
import { Figure } from '../figure'
import { MessageText } from '../message-text'
import { NameLine } from '../name-line'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import type { MessagePageProps } from './types'

/** A third of the page, in whole pixels of a portrait. */
const SIZE = 320

/** The whole page for one Familiar: its face, and all it said. */
export const MessagePage = ({
  character,
  mood,
  message,
  waiting,
  onReturn,
  onHome,
}: MessagePageProps) => {
  const { touch } = useStage()
  const { familiar, colours } = character

  return (
    <div className="flex h-full" style={pageStyle(colours)}>
      <div className="flex shrink-0 items-end">
        <Figure
          character={character}
          size={SIZE}
          talking={mood === 'replying'}
        />
      </div>
      <section className="flex min-w-0 flex-1 flex-col border-l border-(--divider)">
        <NameLine
          name={familiar.name}
          mood={mood}
          className="h-[72px] border-b border-(--divider) px-8"
        />
        {message ? (
          <MessageText
            key={message.after}
            text={message.text}
            live={message.live}
          />
        ) : (
          <div className="flex-1" />
        )}
        {touch && (
          <div className="flex shrink-0 divide-x divide-(--divider) border-t border-(--divider)">
            {waiting && (
              <PageKey
                label={`Back to the ${waiting.toLowerCase()}`}
                onClick={onReturn}
                className="flex-1"
              >
                <span className="flex items-center gap-3 text-[23px] font-semibold">
                  <AppWindowIcon className="size-[30px]" />
                  {waiting}
                </span>
              </PageKey>
            )}
            <PageKey label="Home" onClick={onHome} className="flex-1">
              <HouseIcon />
            </PageKey>
          </div>
        )}
      </section>
    </div>
  )
}
