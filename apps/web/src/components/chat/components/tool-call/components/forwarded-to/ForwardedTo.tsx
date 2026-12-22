import { Link } from '@tanstack/react-router'
import { ArrowBendUpRightIcon } from '@phosphor-icons/react'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { useFamiliars } from '@/lib/workspace'
import type { ForwardedToProps } from './types'

/** Whom a message was passed on to, linking to the DM where they answer it. */
export const ForwardedTo = ({ to }: ForwardedToProps) => {
  const familiar = useFamiliars().find(({ id }) => id === to.familiar)
  return (
    <Marker className="w-fit">
      <MarkerIcon>
        <ArrowBendUpRightIcon />
      </MarkerIcon>
      <MarkerContent>
        Passed to{' '}
        {familiar ? (
          <Link
            to="/dm/$familiar"
            params={{ familiar: String(familiar.id) }}
            className="font-medium hover:underline"
          >
            {familiar.name}
          </Link>
        ) : (
          to.name
        )}
      </MarkerContent>
    </Marker>
  )
}
