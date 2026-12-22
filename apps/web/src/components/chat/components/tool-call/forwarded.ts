import type { ForwardedDetails, ToolCall } from '@familiar-ai/client'

/** Whom a finished `forward_message` call passed a message on to, if it did. */
export const forwardedTo = ({
  name,
  status,
  details,
}: ToolCall): Pick<ForwardedDetails, 'familiar' | 'name'> | undefined => {
  if (name !== 'forward_message' || status !== 'done') {
    return undefined
  }
  const to = details as Partial<ForwardedDetails> | null | undefined
  return typeof to?.familiar === 'number' && typeof to.name === 'string'
    ? { familiar: to.familiar, name: to.name }
    : undefined
}
