import { Drawer, DrawerContent, DrawerTrigger } from '@/components/ui/drawer'
import type { ModelChoiceProps } from '../../types'
import { ModelTrigger } from '../model-trigger'
import { DrawerViews } from './components/drawer-views'

/**
 * Models and reasoning on a phone, in a drawer. Its height is fixed, so it
 * doesn't move between views or as a search narrows the list; its views
 * mount each time it opens, so it starts on the models.
 */
export const ModelDrawer = (props: ModelChoiceProps) => (
  <Drawer showSwipeHandle>
    <DrawerTrigger
      render={<ModelTrigger current={props.current} level={props.level} />}
    />
    <DrawerContent className="pb-[env(safe-area-inset-bottom)] [--drawer-content-height:min(36rem,calc(100dvh-6rem))]">
      <DrawerViews {...props} />
    </DrawerContent>
  </Drawer>
)
