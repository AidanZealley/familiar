import { cn } from 'cn'
import { useWorkspace } from '@/lib/familiar'
import { dmOf, roomsOf } from '@/lib/workspace'
import { Figure } from '../figure'
import type { HomeColumnProps } from './types'

/** What's going on with a Familiar, in a word or two. */
const useNews = (familiar: number) =>
  useWorkspace(({ rooms }) => {
    const dm = dmOf(roomsOf(rooms), familiar)
    const listing = dm && rooms?.rooms[dm.id]
    return listing?.turns.length
      ? 'Working'
      : listing?.unread
        ? `${listing.unread} new`
        : undefined
  })

/** One Familiar on Home: a strip of its colour, its name and its face. */
export const HomeColumn = ({
  character,
  size,
  small = false,
  onPick,
}: HomeColumnProps) => {
  const { familiar, colours } = character
  const news = useNews(familiar.id)
  const words = (
    <div className={cn('w-full', small ? 'px-2.5 pt-3' : 'p-5')}>
      <p
        className={cn(
          'truncate leading-tight font-semibold',
          small ? 'text-[16px]' : 'text-[28px]',
        )}
      >
        {familiar.name}
      </p>
      {news && !small && (
        <p className="mt-2 truncate text-[19px] leading-tight">{news}</p>
      )}
    </div>
  )
  const figure = <Figure character={character} size={size} centred />
  const style = { background: colours.paper, color: colours.ink }
  const layout =
    'flex min-w-0 flex-col items-center justify-between overflow-hidden text-left'

  return onPick ? (
    <button
      onClick={onPick}
      className={cn(
        layout,
        'flex-1 snap-start outline-none focus-visible:ring-4 focus-visible:ring-ring focus-visible:ring-inset active:opacity-70',
      )}
      style={{ ...style, minWidth: size }}
    >
      {words}
      {figure}
    </button>
  ) : (
    <div className={layout} style={style}>
      {words}
      {figure}
    </div>
  )
}
