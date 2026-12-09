import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import type { SettingsFooterProps } from './types'

/**
 * A settings form's Discard and Save, last in the form: at the foot of the
 * category however short the form, and glass stuck there as it scrolls, as
 * the conversation's header sits over the conversation. It reaches past the
 * category's padding to its edges, and down over its bottom padding, so it
 * meets the dialog's foot. Its form fills the category, as a column, for it
 * to sit at the bottom.
 */
export const SettingsFooter = ({
  canSave,
  saving,
  onDiscard,
}: SettingsFooterProps) => (
  <div className="sticky bottom-0 z-10 -mx-4 mt-auto -mb-[max(1.5rem,env(safe-area-inset-bottom))] flex justify-end gap-2 border-t bg-popover/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md md:-mx-6 md:px-6">
    {onDiscard && (
      <Button type="button" variant="outline" onClick={onDiscard}>
        Discard
      </Button>
    )}
    <LoadingButton type="submit" isLoading={saving} disabled={!canSave}>
      Save
    </LoadingButton>
  </div>
)
