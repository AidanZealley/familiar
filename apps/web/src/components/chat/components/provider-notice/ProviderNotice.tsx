import { KeyIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { Notice } from '@/components/notice'
import { Button } from '@/components/ui/button'
import { useDialogs } from '@/lib/dialogs'
import { useWorkspace } from '@/lib/familiar'
import { modelDefaultsQuery } from '@/lib/models'
import { needingSignIn } from '@/lib/providers'
import { useFamiliars } from '@/lib/workspace'
import type { ProviderNoticeProps } from './types'

/**
 * Above the composer while a Familiar here runs on ChatGPT without a working
 * sign-in. Connecting a provider is Settings › Providers' job, so it only
 * links there.
 */
export const ProviderNotice = ({ room }: ProviderNoticeProps) => {
  const account = useWorkspace((state) => state.account)
  const familiars = useFamiliars()
  const { data: defaults } = useQuery(modelDefaultsQuery)
  const { open } = useDialogs()
  const ids: readonly number[] =
    room.kind === 'dm' ? [room.familiar] : room.familiars
  const needing = needingSignIn(
    account,
    familiars.filter(({ id }) => ids.includes(id)),
    defaults,
  )

  if (!needing.length) {
    return null
  }
  const expired = account?.status === 'expired'
  const whose = needing.length === 1 ? `${needing[0].name}’s` : 'Your'
  return (
    <Notice
      className="mx-4"
      icon={KeyIcon}
      title={
        expired
          ? `${whose} ChatGPT sign-in stopped working`
          : 'Connect a model provider'
      }
      description={
        expired
          ? 'Sign in again, or choose another model.'
          : 'Use your ChatGPT subscription or an API key.'
      }
      action={
        <Button onClick={() => open({ kind: 'settings' }, 'providers')}>
          {expired ? 'Open Providers' : 'Choose a provider'}
        </Button>
      }
    />
  )
}
