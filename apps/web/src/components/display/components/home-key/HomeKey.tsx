import { HouseIcon } from '@phosphor-icons/react'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import type { HomeKeyProps } from './types'

/**
 * Back to Home, under the Familiar. Its icon is the same distance from the
 * screen's corner on every page, however wide the column. A TV has none.
 */
export const HomeKey = ({ onClick }: HomeKeyProps) => {
  const { touch } = useStage()
  return (
    touch && (
      <PageKey
        label="Home"
        onClick={onClick}
        className="w-full shrink-0 justify-items-start border-t border-(--divider) px-6"
      >
        <HouseIcon />
      </PageKey>
    )
  )
}
