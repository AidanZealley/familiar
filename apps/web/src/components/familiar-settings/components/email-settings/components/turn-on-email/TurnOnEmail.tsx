import { EnvelopeSimpleIcon } from '@phosphor-icons/react'
import { LoadingButton } from '@/components/loading-button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import type { TurnOnEmailProps } from './types'

/** The offer to let a Familiar read a mailbox. */
export const TurnOnEmail = ({
  familiar,
  busy,
  error,
  onTurnOn,
}: TurnOnEmailProps) => (
  <Empty>
    <EmptyHeader>
      <EmptyMedia variant="icon">
        <EnvelopeSimpleIcon />
      </EmptyMedia>
      <EmptyTitle>Email is off for {familiar.name}</EmptyTitle>
      <EmptyDescription>
        Give {familiar.name} a mailbox to read, for things like login codes and
        orders. It can't send, delete or mark anything as read.
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent>
      <LoadingButton isLoading={busy} onClick={onTurnOn}>
        <EnvelopeSimpleIcon />
        Turn on email
      </LoadingButton>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </EmptyContent>
  </Empty>
)
