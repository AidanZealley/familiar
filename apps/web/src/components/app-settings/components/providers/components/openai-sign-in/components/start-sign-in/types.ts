import type { AccountState } from '@familiar-ai/client'

export type StartSignInProps = {
  account: Extract<AccountState, { status: 'signed-out' | 'expired' }>
}
