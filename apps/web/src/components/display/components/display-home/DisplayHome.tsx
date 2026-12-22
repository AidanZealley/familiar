import { cn } from 'cn'
import { useEffect, useRef, useState } from 'react'
import { Clock } from '../clock'
import { HomeColumn } from '../home-column'
import { STAGE_WIDTH, useStage } from '../stage/size'
import type { DisplayHomeProps } from './types'

const HEADER = 88
const COLUMN = 224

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
 * The time, and everyone, to choose who's on this display. By touch, four and a
 * bit fit, so the fifth says there are more to swipe to. A TV has no one to
 * swipe it, so it shows them all.
 */
export const DisplayHome = ({ characters, onPick }: DisplayHomeProps) => {
  const { height, touch } = useStage()
  const [from, setFrom] = useState(scrolled)
  const list = useRef<HTMLDivElement>(null)
  const grid = gridFor(characters.length, height - HEADER)

  useEffect(() => {
    list.current?.scrollTo({ left: scrolled, behavior: 'instant' })
  }, [])

  return (
    <div className="flex h-full flex-col">
      <header
        className="flex shrink-0 items-center justify-between gap-6 px-5"
        style={{ height: HEADER }}
      >
        <Clock />
        {touch && characters.length * COLUMN > STAGE_WIDTH && (
          <div aria-hidden className="flex gap-1.5">
            {characters.map(({ familiar, colours }, index) => {
              const middle = (index + 0.5) * COLUMN
              const seen = middle >= from && middle <= from + STAGE_WIDTH
              return (
                <span
                  key={familiar.id}
                  className={cn(
                    'size-3.5 transition-opacity',
                    !seen && 'opacity-30',
                  )}
                  style={{ background: colours.paper }}
                />
              )
            })}
          </div>
        )}
      </header>
      {touch ? (
        <div
          ref={list}
          className="flex min-h-0 flex-1 snap-x snap-proximity [scrollbar-width:none] gap-0.5 overflow-x-auto overscroll-x-contain"
          onScroll={({ currentTarget }) => {
            scrolled = currentTarget.scrollLeft
            setFrom(scrolled)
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
              size={COLUMN}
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
