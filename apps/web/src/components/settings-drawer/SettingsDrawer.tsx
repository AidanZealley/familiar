import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { useIsPhone } from '@/lib/media'
import type { SettingsDrawerProps } from './types'

/**
 * From the side, or up from the bottom on a phone. Its
 * content mounts each time it opens, so a form inside starts fresh.
 * It only slides on a phone: beside the settings dialog, each frame would
 * redraw the blur behind that dialog, which stutters.
 */
export const SettingsDrawer = ({
  open,
  onClose,
  title,
  description,
  children,
}: SettingsDrawerProps) => {
  const mobile = useIsPhone()

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => !next && onClose()}
      swipeDirection={mobile ? 'down' : 'right'}
    >
      <DrawerContent className="md:transition-none">
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <DrawerDescription>{description}</DrawerDescription>
        </DrawerHeader>
        {children}
      </DrawerContent>
    </Drawer>
  )
}
