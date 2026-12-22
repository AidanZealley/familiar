import type { ForwardedDetails } from '@familiar-ai/client'

export type ForwardedToProps = {
  to: Pick<ForwardedDetails, 'familiar' | 'name'>
}
