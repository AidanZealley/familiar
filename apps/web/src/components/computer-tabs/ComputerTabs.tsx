import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useComputerControl } from '@/lib/computer-control'
import { partNames } from '@/lib/computers'
import type { ComputerTabsProps } from './types'

/**
 * Which screen of a Familiar's computer is shown: its desktop or its
 * browser, each marked while this tab has control of it.
 */
export const ComputerTabs = ({
  familiar,
  part,
  onChange,
  className,
}: ComputerTabsProps) => {
  const held = {
    desktop: useComputerControl(familiar.id, 'desktop') === 'held',
    browser: useComputerControl(familiar.id, 'browser') === 'held',
  }
  return (
    <Tabs value={part} onValueChange={onChange}>
      <TabsList aria-label="Screen" className={className}>
        {(['desktop', 'browser'] as const).map((name) => (
          <TabsTrigger key={name} value={name} className="px-2.5">
            {partNames[name]}
            {held[name] && (
              <span
                role="img"
                aria-label="You have control"
                className="absolute top-0.5 right-0.5 size-1.5 bg-primary"
              />
            )}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}
