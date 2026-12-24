import { CopyIcon } from '@phosphor-icons/react'
import { toast } from '@/components/ui/toast'
import { Button } from '@/components/ui/button'
import type { CopyTextProps } from './types'

/** Text to paste elsewhere, whole and selectable, with a button that copies it. */
export const CopyText = ({ text, label }: CopyTextProps) => {
  const copy = async () => {
    try {
      // Browsers offer no clipboard over plain HTTP.
      await navigator.clipboard.writeText(text)
      toast.add({ type: 'success', title: `${label} copied` })
    } catch {
      toast.add({
        type: 'error',
        title: `Couldn't copy: select the ${label} and copy it yourself`,
      })
    }
  }

  return (
    <div className="flex min-w-0 items-start gap-1 bg-muted py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
        {text}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Copy ${label}`}
        onClick={() => void copy()}
      >
        <CopyIcon />
      </Button>
    </div>
  )
}
