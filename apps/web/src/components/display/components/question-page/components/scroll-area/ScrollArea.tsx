import { ArrowDownIcon } from '@phosphor-icons/react'
import { useCallback, useState } from 'react'
import { useStage } from '../../../stage/size'
import type { ScrollAreaProps } from './types'

/**
 * Scrolls what doesn't fit, and says when its end is out of sight, so nobody
 * approves what they haven't seen. The notice is over the text, so that coming
 * and going never moves it.
 */
export const ScrollArea = ({ children }: ScrollAreaProps) => {
  const { touch } = useStage()
  const [hasMore, setHasMore] = useState(false)
  // The browser's own answer, as the stage's scale throws off measurements.
  const watchEnd = useCallback((end: HTMLDivElement) => {
    const observer = new IntersectionObserver((entries) =>
      setHasMore(!entries.at(-1)!.isIntersecting),
    )
    observer.observe(end)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="relative min-h-0 flex-1">
      <div className="h-full scrollbar-none overflow-y-auto overscroll-contain">
        <div className="flex min-h-full flex-col">
          {children}
          <div ref={watchEnd} className="-mt-px h-px shrink-0" />
        </div>
      </div>
      {hasMore && (
        <p className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-3 border-t border-(--divider) bg-(--paper) px-8 py-2 text-[20px]">
          {touch ? (
            <>
              <ArrowDownIcon className="size-[24px]" />
              More below
            </>
          ) : (
            "There's more to read in the app"
          )}
        </p>
      )}
    </div>
  )
}
