import { lazy, Suspense } from 'react'
import { useStage } from '../stage/size'
import type { ComputerViewProps } from './types'

// Loaded only once a display shows one, as an Echo Show has little memory.
const ComputerScreen = lazy(() =>
  import('@/components/computer-screen').then((module) => ({
    default: module.ComputerScreen,
  })),
)

/**
 * A Familiar's desktop or browser, live and only to watch: nobody passing can
 * use it from here.
 */
export const ComputerView = ({ familiar, part }: ComputerViewProps) => {
  const { scale } = useStage()

  return (
    <div className="relative size-full overflow-hidden bg-black">
      {/* Undoes the stage's scale: noVNC fits its picture to the size on the
          screen, so inside the scale it would be enlarged twice. */}
      <div
        className="[container-type:size] grid origin-top-left place-items-center"
        style={{
          width: `${100 * scale}%`,
          height: `${100 * scale}%`,
          transform: `scale(${1 / scale})`,
        }}
      >
        <Suspense>
          <ComputerScreen
            familiar={familiar}
            part={part}
            size="room"
            input={false}
            className="w-[min(100cqw,160cqh)]"
          />
        </Suspense>
      </div>
    </div>
  )
}
