import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { WINDOWS } from '@/lib/usage'
import type { WindowPickerProps } from './types'

/** How far back the page looks, in days; one day is shown by the hour. */
export const WindowPicker = ({ value, onChange }: WindowPickerProps) => (
  <Tabs
    value={String(value)}
    onValueChange={(days) =>
      onChange(Number(days) as WindowPickerProps['value'])
    }
  >
    <TabsList aria-label="Window">
      {WINDOWS.map((days) => (
        <TabsTrigger
          key={days}
          value={String(days)}
          aria-label={days === 1 ? 'Last 24 hours' : `Last ${days} days`}
          className="px-2.5"
        >
          {days}d
        </TabsTrigger>
      ))}
    </TabsList>
  </Tabs>
)
