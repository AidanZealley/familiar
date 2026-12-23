import { AppWindowIcon } from '@phosphor-icons/react'
import { pageStyle } from '../../page-style'
import { Figure } from '../figure'
import { HomeKey } from '../home-key'
import { MessageText } from '../message-text'
import { NameLine } from '../name-line'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import { TalkFailure } from '../talk-failure'
import { TalkKey } from '../talk-key'
import type { MessagePageProps } from './types'

/** A third of the page, in whole pixels of a portrait. */
const SIZE = 320

/** The whole page for one Familiar: its face, and all it said. */
export const MessagePage = ({
  character,
  mood,
  message,
  waiting,
  talk,
  onReturn,
  onHome,
}: MessagePageProps) => {
  const { touch } = useStage()
  const { familiar, colours } = character

  return (
    <div className="flex h-full" style={pageStyle(colours)}>
      <div className="flex shrink-0 flex-col justify-end">
        <HomeKey onClick={onHome} />
        <Figure
          character={character}
          size={SIZE}
          talking={mood === 'replying'}
        />
      </div>
      <section className="flex min-w-0 flex-1 flex-col border-l border-(--divider)">
        <div className="flex h-[72px] shrink-0 border-b border-(--divider)">
          <NameLine
            name={familiar.name}
            mood={mood}
            className="h-full min-w-0 flex-1 pr-6 pl-8"
          />
          <TalkKey talk={talk} />
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {message && (
            <MessageText
              key={message.after}
              text={message.text}
              live={message.live}
            />
          )}
          <TalkFailure
            talk={talk}
            className="min-h-[72px] px-8 py-3 text-[24px]"
          />
        </div>
        {touch && waiting && (
          <PageKey
            label={`Back to the ${waiting.toLowerCase()}`}
            onClick={onReturn}
            className="shrink-0 border-t border-(--divider)"
          >
            <span className="flex items-center gap-3 text-[23px] font-semibold">
              <AppWindowIcon className="size-[30px]" />
              {waiting}
            </span>
          </PageKey>
        )}
      </section>
    </div>
  )
}
