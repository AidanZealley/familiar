import { BellSlashIcon, DotsThreeIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { NoticeMenuProps } from './types'

/** A notice's ⋯ menu. */
export const NoticeMenu = ({ title, onSeeLess }: NoticeMenuProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={
        <Button
          variant="ghost"
          size="icon-xs"
          className="-my-0.5"
          aria-label={`More for ${title}`}
        />
      }
    >
      <DotsThreeIcon />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-auto">
      <DropdownMenuItem onClick={onSeeLess}>
        <BellSlashIcon />
        See less
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
)
