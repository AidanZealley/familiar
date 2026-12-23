import { RoomProvider } from '@familiar-ai/client/react'
import { useMemo, useState } from 'react'
import { partNames } from '@/lib/computers'
import { latestMessage, waitingQuestion } from '@/lib/latest-message'
import { useChat } from '../../chat'
import { useTalk } from '../../talk'
import type { Mood, Shown } from '../../types'
import { MediaPage } from '../media-page'
import { MessagePage } from '../message-page'
import { QuestionPage } from '../question-page'
import type { PosterProps } from './types'

const nameOf = (media: Shown) =>
  media.kind === 'computer'
    ? partNames[media.part]
    : media.kind === 'card'
      ? 'Card'
      : media.images.length > 1
        ? 'Pictures'
        : 'Picture'

/**
 * One Familiar, filling the screen with its own colour: its face and the newest
 * thing it said in the person's chat with it, as it's written, or what that
 * showed, or else its computer. A question it's waiting on is in front of all.
 */
export const Poster = ({
  character,
  view,
  shown,
  display,
  canTalk,
  onHome,
}: PosterProps) => {
  const { familiar } = character
  const { room, transcript, jobs } = useChat(familiar.id)
  const message = useMemo(
    () => transcript && latestMessage(transcript, familiar.id),
    [transcript, familiar.id],
  )
  const waiting = waitingQuestion(familiar.id, transcript, jobs)
  /** What the message is opened over, as `source`. */
  const [reading, setReading] = useState<string | number>()
  const mood: Mood = message?.live
    ? 'replying'
    : transcript?.busy
      ? 'thinking'
      : 'idle'
  const talk = useTalk(display, familiar.id, canTalk, mood)
  const media: Shown | undefined =
    message?.media ??
    (view.computer ? { kind: 'computer', part: view.computer } : undefined)
  // Where that came from: anything newer, or being told to show the computer
  // again, is in front by itself, while a computer stays behind as replies come.
  const source = message?.media ? message.id : shown
  const isReading = !media || reading === source
  const words = message ?? { text: `Hello, I'm ${familiar.name}.` }

  return (
    <div className="relative h-full">
      {room && media && (
        // It carries on behind the message, so going back is instant.
        <div className="h-full" inert={isReading || !!waiting}>
          <RoomProvider store={room}>
            <MediaPage
              character={character}
              mood={mood}
              text={words.text}
              media={media}
              talk={talk}
              onRead={() => setReading(source)}
              onHome={onHome}
            />
          </RoomProvider>
        </div>
      )}
      {isReading && (
        <div className="absolute inset-0" inert={!!waiting}>
          <MessagePage
            character={character}
            mood={mood}
            message={transcript && words}
            waiting={media && nameOf(media)}
            talk={talk}
            onReturn={() => setReading(undefined)}
            onHome={onHome}
          />
        </div>
      )}
      {room && waiting && (
        <div className="absolute inset-0">
          <RoomProvider store={room}>
            <QuestionPage
              key={waiting.question.id}
              character={character}
              question={waiting.question}
              job={waiting.job}
              onHome={onHome}
            />
          </RoomProvider>
        </div>
      )}
    </div>
  )
}
