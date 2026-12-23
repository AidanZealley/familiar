import { useEffect, useRef } from 'react'
import { Clock } from '../clock'
import { HomeColumn } from '../home-column'
import { STAGE_WIDTH, useStage } from '../stage/size'
import type { DisplayHomeProps } from './types'

const HEADER = 88
/** How many fit side by side with a whole face each. */
const FIT = 4
const COLUMN = 224
/** With more than fit, wide enough that the screen's edge cuts through a face. */
const WIDE = 288

/** Where Home was left, for coming back to it. */
let scrolled = 0

/** The grid that shows `count` Familiars at once in `height`, faces as large as fit. */
const gridFor = (count: number, height: number) => {
  const rows = count <= 5 ? 1 : count <= 16 ? 2 : 3
  const columns = Math.ceil(count / rows)
  // A row also needs its name above the face.
  const room = Math.min(STAGE_WIDTH / columns, height / rows - 40)
  return { columns, size: Math.max(32, Math.floor(room / 32) * 32) }
}

/**
 * The time, and everyone, to choose who's on this display. By touch, the
 * edge cuts through a face when there are more to swipe to. A TV has no one to
 * swipe it, so it shows them all.
 */
export const DisplayHome = ({ characters, onPick }: DisplayHomeProps) => {
  const { height, touch } = useStage()
  const list = useRef<HTMLDivElement>(null)
  const grid = gridFor(characters.length, height - HEADER)

  useEffect(() => {
    list.current?.scrollTo({ left: scrolled, behavior: 'instant' })
  }, [])

  return (
    <div className="flex h-full flex-col">
      <header
        className="flex shrink-0 items-center justify-between px-5"
        style={{ height: HEADER }}
      >
        <Clock />
      </header>
      {touch ? (
        <div
          ref={list}
          className="flex min-h-0 flex-1 snap-x snap-proximity [scrollbar-width:none] gap-0.5 overflow-x-auto overscroll-x-contain"
          onScroll={({ currentTarget }) => {
            scrolled = currentTarget.scrollLeft
          }}
          onWheel={({ currentTarget, deltaX, deltaY }) => {
            // A mouse's wheel only goes up and down.
            if (!deltaX) {
              currentTarget.scrollBy({ left: deltaY })
            }
          }}
        >
          {characters.map((character) => (
            <HomeColumn
              key={character.familiar.id}
              character={character}
              size={characters.length > FIT ? WIDE : COLUMN}
              onPick={() => onPick(character.familiar.id)}
            />
          ))}
        </div>
      ) : (
        <div
          className="grid min-h-0 flex-1 auto-rows-fr gap-0.5"
          style={{ gridTemplateColumns: `repeat(${grid.columns}, 1fr)` }}
        >
          {characters.map((character) => (
            <HomeColumn
              key={character.familiar.id}
              character={character}
              size={grid.size}
              small={characters.length > 5}
            />
          ))}
        </div>
      )}
    </div>
  )
}
