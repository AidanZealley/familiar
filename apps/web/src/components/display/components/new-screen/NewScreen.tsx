import type { NewScreenProps } from './types'

/** A screen nobody has added yet: the number to look for in Settings. */
export const NewScreen = ({ code }: NewScreenProps) => (
  <div className="flex h-full flex-col justify-between p-10">
    <p className="text-[26px] font-semibold">New display</p>
    <p className="text-[176px] leading-none font-semibold tabular-nums">
      {code}
    </p>
    <p className="max-w-[34ch] text-[26px] leading-snug text-muted-foreground">
      In Familiar, open Settings, then Displays, and add this number.
    </p>
  </div>
)
