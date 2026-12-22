import { ArrowBendUpRightIcon } from '@phosphor-icons/react'
import { FamiliarLink } from '@/components/familiar-link'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import type { ForwardedByProps } from './types'

/** Which Familiar passed a message on here, with what it added in its words. */
export const ForwardedBy = ({ by }: ForwardedByProps) => (
  <div className="flex max-w-[min(80%,42rem)] flex-col items-end gap-1 text-xs">
    <Marker className="w-fit">
      <MarkerIcon>
        <ArrowBendUpRightIcon />
      </MarkerIcon>
      <MarkerContent>
        Handed off from <FamiliarLink id={by.familiar} then={by.name} />
      </MarkerContent>
    </Marker>
    {by.context && (
      <p className="border-r-2 pr-2.5 text-right text-muted-foreground italic">
        {by.context}
      </p>
    )}
  </div>
)
