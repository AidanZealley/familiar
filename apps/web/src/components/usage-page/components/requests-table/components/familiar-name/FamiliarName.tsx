import { nameOf, useFamiliars } from '@/lib/workspace'
import type { FamiliarNameProps } from './types'

/** A Familiar's name now; for one since removed, `Removed Familiar`. */
export const FamiliarName = ({ id }: FamiliarNameProps) => (
  <>{nameOf(useFamiliars(), id)}</>
)
