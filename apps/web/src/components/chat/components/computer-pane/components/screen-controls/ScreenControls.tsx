import { cn } from 'cn'
import { ComputerTabs } from '@/components/computer-tabs'
import { TakeOverButton } from '@/components/take-over-button'
import { COMPACT } from './compact'
import { ScreenKeys } from './components/screen-keys'
import type { ScreenControlsProps } from './types'

/**
 * Under a full screen: which part it shows, then Take over while watching,
 * and while this tab has control, its keys, then Hand back. In the pane's
 * bottom-right corner beside the chat; a strip of its own below the screen on
 * a phone, where the tabs take a row above the keys.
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
    className="flex items-center justify-center gap-1 docked:absolute docked:right-4 docked:bottom-3.5 stacked:w-full stacked:flex-wrap stacked:py-1.5"
  >
    <div className={cn('flex justify-center', controlling && 'stacked:w-full')}>
      <ComputerTabs familiar={familiar} part={part} onChange={onPartChange} />
    </div>
    {/* Keyed, so a latched key never goes to the other screen. */}
    {controlling && <ScreenKeys key={part} sendKey={sendKey} />}
    <TakeOverButton
      familiar={familiar}
      part={part}
      attention={attention}
      className={cn(controlling && COMPACT)}
    />
  </div>
)
