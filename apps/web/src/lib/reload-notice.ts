import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { toast } from '@/components/ui/toast'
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
      toast.close(id)
      return
    }
    toast.add({
      title: 'Familiar was updated',
      id,
      timeout: 0,
      actionProps: {
        children: 'Reload',
        onClick: () => window.location.reload(),
      },
    })
  }, [version])
}
