import { useMutation } from '@tanstack/react-query'
import { LoadingButton } from '@/components/loading-button'
import { workspace } from '@/lib/familiar'

/** Stops the sign-in, back to the button that starts one. */
export const CancelSignIn = () => {
  const cancel = useMutation({
    mutationKey: ['sign-in'],
    mutationFn: () => workspace.account.cancelSignIn(),
  })

  return (
    <LoadingButton
      variant="ghost"
      isLoading={cancel.isPending}
      onClick={() => cancel.mutate()}
    >
      Cancel
    </LoadingButton>
  )
}
