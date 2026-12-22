import { RoomProvider } from '@familiar-ai/client/react'
import { useMemo, useState } from 'react'
import {
  latestMessage,
  waitingQuestion,
  type Media,
} from '@/lib/latest-message'
import { useChat } from '../../chat'
import type { Mood } from '../../types'
import { MediaPage } from '../media-page'
import { MessagePage } from '../message-page'
import { QuestionPage } from '../question-page'
import type { PosterProps } from './types'

const nameOf = (media: Media) =>
  media.kind === 'card'
    ? 'Card'
    : media.images.length > 1
      ? 'Pictures'
      : 'Picture'

/**
 * One Familiar, filling the screen with its own colour: its face and the newest
 * thing it said in the person's chat with it, as it's written, or what that
 * showed. A question it's waiting on is in front of either.
 */
export const Poster = ({ character, onHome }: PosterProps) => {
  const { familiar } = character
  const { room, transcript } = useChat(familiar.id)
  const message = useMemo(
    () => transcript && latestMessage(transcript, familiar.id),
    [transcript, familiar.id],
  )
  const question = transcript && waitingQuestion(transcript, familiar.id)
  /**
   * The message opened over what it showed. By its ID, so anything newer is in
   * front by itself.
   */
  const [reading, setReading] = useState<string>()
  const mood: Mood = message?.live
    ? 'replying'
    : transcript?.busy
      ? 'thinking'
      : 'idle'
  const media = message?.media
  const isReading = !media || reading === message.id

  return (
    <div className="relative h-full">
      {room && media && (
        // It carries on behind the message, so going back is instant.
        <div className="h-full" inert={isReading || !!question}>
          <RoomProvider store={room}>
            <MediaPage
              character={character}
              mood={mood}
              text={message.text}
              media={media}
              onRead={() => setReading(message.id)}
              onHome={onHome}
            />
          </RoomProvider>
        </div>
      )}
      {isReading && (
        <div className="absolute inset-0" inert={!!question}>
          <MessagePage
            character={character}
            mood={mood}
            message={
              transcript &&
              (message ?? { text: `Hello, I'm ${familiar.name}.` })
            }
            waiting={media && nameOf(media)}
            onReturn={() => setReading(undefined)}
            onHome={onHome}
          />
        </div>
      )}
      {room && question && (
        <div className="absolute inset-0">
          <RoomProvider store={room}>
            <QuestionPage
              key={question.id}
              character={character}
              question={question}
              onHome={onHome}
            />
          </RoomProvider>
        </div>
      )}
    </div>
  )
}
