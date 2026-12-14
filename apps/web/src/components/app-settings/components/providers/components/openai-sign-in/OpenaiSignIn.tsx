import { useMutation, useMutationState } from '@tanstack/react-query'
import { SignOutIcon } from '@phosphor-icons/react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { Badge } from '@/components/ui/badge'
import { LoadingButton } from '@/components/loading-button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldTitle,
} from '@/components/ui/field'
import { useWorkspace, workspace } from '@/lib/familiar'
import { BrowserSignIn } from './components/browser-sign-in'
import { CancelSignIn } from './components/cancel-sign-in'
import { StartSignIn } from './components/start-sign-in'

/**
 * OpenAI, reached through the workspace's ChatGPT sign-in. It works from any
 * device, so this one will do. Nothing when the host reaches its models
 * another way and sends no account.
 */
export const OpenaiSignIn = () => {
  const account = useWorkspace((state) => state.account)
  const signOut = useMutation({
    mutationFn: () => workspace.account.signOut(),
  })
  // A request refused on its way. How the sign-in itself went arrives as
  // the account's own state.
  const error = useMutationState({
    filters: { mutationKey: ['sign-in'] },
    select: (mutation) => mutation.state.error,
  }).at(-1)

  if (!account) {
    return null
  }
  const signedIn = account.status === 'signed-in'
  return (
    <Field>
      <FieldTitle>
        OpenAI
        <Badge variant={signedIn ? 'secondary' : 'outline'}>
          {signedIn ? 'Signed in' : 'Not signed in'}
        </Badge>
      </FieldTitle>
      {account.status === 'signed-in' ? (
        <div className="flex items-center justify-between gap-2">
          <FieldDescription>
            Through your ChatGPT subscription.
          </FieldDescription>
          <LoadingButton
            variant="outline"
            isLoading={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            <SignOutIcon />
            Sign out
          </LoadingButton>
        </div>
      ) : account.status !== 'signing-in' ? (
        <StartSignIn account={account} />
      ) : account.url ? (
        <section className="flex flex-col gap-3 border bg-card p-3">
          <BrowserSignIn url={account.url} paste={account.paste ?? false} />
        </section>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <HourglassSpinner className="size-4" />
            Starting sign-in…
          </p>
          <CancelSignIn />
        </div>
      )}
      <FieldError>{error?.message}</FieldError>
      {signOut.error && (
        <FieldError>Couldn't sign out: {signOut.error.message}</FieldError>
      )}
    </Field>
  )
}
