import { useMutation } from '@tanstack/react-query'
import { LoadingButton } from '@/components/loading-button'
import { FieldDescription, FieldError } from '@/components/ui/field'
import { workspace } from '@/lib/familiar'
import type { StartSignInProps } from './types'

/** Why to sign in, how the last try failed, and the button that starts one. */
export const StartSignIn = ({ account }: StartSignInProps) => {
  const signIn = useMutation({
    mutationKey: ['sign-in'],
    mutationFn: () => workspace.account.signIn(),
  })

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <FieldDescription>
          {account.status === 'expired'
            ? 'Your ChatGPT sign-in stopped working.'
            : 'Use your ChatGPT subscription.'}
        </FieldDescription>
        <LoadingButton
          variant="outline"
          isLoading={signIn.isPending}
          onClick={() => signIn.mutate()}
        >
          Sign in
        </LoadingButton>
      </div>
      <FieldError>{account.error}</FieldError>
    </>
  )
}
