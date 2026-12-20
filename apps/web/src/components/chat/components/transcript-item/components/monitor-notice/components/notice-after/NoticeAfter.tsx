import { BellSlashIcon, EyeSlashIcon } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import type { NoticeAfterProps } from './types'

const WORDS = {
  quieter: 'Quieter from now on',
  kept: 'Kept, quietly',
  stopped: 'Stopped watching',
}

/** What happened to the monitor from its notice, in one line. */
export const NoticeAfter = ({
  after,
  canUndo,
  onUndo,
  undoing,
}: NoticeAfterProps) => (
  <Marker>
    <MarkerIcon>
      {after.outcome === 'stopped' ? <EyeSlashIcon /> : <BellSlashIcon />}
    </MarkerIcon>
    <MarkerContent>{WORDS[after.outcome]}</MarkerContent>
    {canUndo && (
      <Button
        variant="link"
        size="xs"
        className="-my-1 h-auto px-0"
        disabled={undoing}
        onClick={onUndo}
      >
        Undo
      </Button>
    )}
  </Marker>
)
