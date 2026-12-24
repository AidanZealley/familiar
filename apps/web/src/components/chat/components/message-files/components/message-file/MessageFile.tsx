import { DownloadSimpleIcon } from '@phosphor-icons/react'
import { useRoomStore } from '@familiar-ai/client/react'
import { useState } from 'react'
import { toast } from '@/components/ui/toast'
import { LoadingButton } from '@/components/loading-button'
import { downloadFile } from '@/lib/download'
import { FileLabel } from '../../../file-label'
import type { MessageFileProps } from './types'

/**
 * One of a message's files, with a button that downloads it. The host keeps
 * files only for a while, so the button finds out whether it still has this
 * one, and gives way to saying so if not.
 */
export const MessageFile = ({ file }: MessageFileProps) => {
  const store = useRoomStore()
  const [state, setState] = useState<'idle' | 'checking' | 'gone'>('idle')

  const download = async () => {
    setState('checking')
    try {
      const kept = await downloadFile(store.fileUrl(file.id), file.name)
      setState(kept ? 'idle' : 'gone')
    } catch {
      setState('idle')
      toast.add({
        type: 'error',
        title: `Couldn't download ${file.name}. Try again.`,
      })
    }
  }

  return (
    <FileLabel
      name={file.name}
      size={file.size}
      gone={state === 'gone'}
      action={
        state !== 'gone' && (
          <LoadingButton
            variant="ghost"
            size="icon"
            aria-label={`Download ${file.name}`}
            isLoading={state === 'checking'}
            onClick={() => void download()}
          >
            <DownloadSimpleIcon />
          </LoadingButton>
        )
      }
    />
  )
}
