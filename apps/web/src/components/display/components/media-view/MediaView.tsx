import { useRoomStore } from '@familiar-ai/client/react'
import { LiveCard } from '@/components/chat/components/live-card'
import { ComputerView } from '../computer-view'
import type { MediaViewProps } from './types'

/** What a Familiar is showing: a live card, large enough to tap, pictures, or its computer. */
export const MediaView = ({ media, familiar }: MediaViewProps) => {
  const room = useRoomStore()
  if (media.kind === 'computer') {
    return <ComputerView familiar={familiar} part={media.part} />
  }
  return media.kind === 'card' ? (
    <div className="flex h-full [scrollbar-width:none] flex-col overflow-y-auto p-6">
      <div className="my-auto w-full [zoom:1.6] [&>*]:max-w-none">
        <LiveCard
          key={media.call}
          spec={media.spec}
          familiar={familiar.id}
          call={media.call}
        />
      </div>
    </div>
  ) : (
    <div
      className="grid h-full auto-rows-fr gap-0.5"
      style={{
        gridTemplateColumns: `repeat(${Math.ceil(Math.sqrt(media.images.length))}, 1fr)`,
      }}
    >
      {media.images.map(({ id }) => (
        <img
          key={id}
          src={room.imageUrl(id)}
          alt=""
          draggable={false}
          className="size-full min-h-0 object-contain"
        />
      ))}
    </div>
  )
}
