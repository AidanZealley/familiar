import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { queryClient, useWorkspace } from './familiar'
import { reloadFor, updateQuery } from './updates'

/**
 * The version Familiar runs, once it isn't this page's.
 *
 * It looks again when the page comes back to the front, as every query does,
 * and when the workspace's stream is answered, as after the restart that
 * ends an update; `outdated` is the answer of one the page can't follow.
 */
export const useNewVersion = () => {
  const { data: version } = useQuery({ ...updateQuery, select: reloadFor })
  const answered = useWorkspace(
    ({ connection }) => connection === 'open' || connection === 'outdated',
  )

  useEffect(() => {
    if (answered) {
      void queryClient.invalidateQueries({ queryKey: updateQuery.queryKey })
    }
  }, [answered])

  return version
}

/**
 * Offers a reload in a toast once Familiar runs another version than this
 * page, until it's taken or dismissed: once for each version. It never
 * reloads by itself, as someone may be typing.
 */
export const useReloadNotice = () => {
  const version = useNewVersion()

  useEffect(() => {
    const id = 'reload'
    if (!version) {
      // Rolled back to this page's version, if it was showing.
      toast.dismiss(id)
      return
    }
    toast('Familiar was updated', {
      id,
      duration: Infinity,
      cancel: { label: 'Dismiss', onClick: () => {} },
      action: { label: 'Reload', onClick: () => window.location.reload() },
    })
  }, [version])
}
