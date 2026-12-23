import { HouseIcon } from '@phosphor-icons/react'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import type { HomeKeyProps } from './types'

/**
 * Back to Home, at the top of the Familiar's column. Its icon is the same distance from the
 * screen's corner on every page, however wide the column. A TV has none.
 */
export const HomeKey = ({ onClick }: HomeKeyProps) => {
  const { touch } = useStage()
  return (
    touch && (
      <PageKey
        label="Home"
        onClick={onClick}
        className="mb-auto min-h-[72px] w-full justify-items-start border-b border-(--divider) px-6"
      >
        <HouseIcon />
      </PageKey>
    )
  )
}
