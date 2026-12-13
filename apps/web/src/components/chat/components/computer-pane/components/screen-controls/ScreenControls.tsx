import { ComputerTabs } from '@/components/computer-tabs'
import { TakeOverButton } from '@/components/take-over-button'
import { ScreenKeys } from './components/screen-keys'
import type { ScreenControlsProps } from './types'

/**
 * Under a full screen: which part it shows on the left, and Take over, or
 * Hand back, on the right, so neither moves as the other changes. While this
 * tab has control, its keys sit between them, or on a phone, in a row below.
 */
export const ScreenControls = ({
  familiar,
  part,
  onPartChange,
  controlling,
  sendKey,
  attention,
}: ScreenControlsProps) => (
  <div
    // Leaves the keyboard's focus on the screen.
    onMouseDown={(event) => event.preventDefault()}
    className="flex items-center justify-between gap-1 docked:absolute docked:inset-x-4 docked:bottom-3.5 stacked:w-full stacked:flex-wrap stacked:px-2 stacked:py-1.5"
  >
    <ComputerTabs familiar={familiar} part={part} onChange={onPartChange} />
    {controlling && (
      <div className="flex gap-1 docked:ml-auto stacked:order-last stacked:w-full stacked:justify-center">
        {/* Keyed, so a latched key never goes to the other screen. */}
        <ScreenKeys key={part} sendKey={sendKey} />
      </div>
    )}
    <TakeOverButton familiar={familiar} part={part} attention={attention} />
  </div>
)
