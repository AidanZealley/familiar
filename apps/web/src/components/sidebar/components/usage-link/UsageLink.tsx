import { ChartBarIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { Item, ItemContent, ItemMedia, ItemTitle } from '@/components/ui/item'

/** Opens the usage page, marked while it's open. */
export const UsageLink = () => (
  <Item
    size="xs"
    className="px-2 hover:bg-muted data-[status=active]:bg-muted"
    render={<Link to="/usage" />}
  >
    <ItemMedia variant="icon">
      <ChartBarIcon />
    </ItemMedia>
    <ItemContent>
      <ItemTitle className="text-sm">Usage</ItemTitle>
    </ItemContent>
  </Item>
)
