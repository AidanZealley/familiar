import type { ToolCall } from '@familiar-ai/client'
import { SHOW_CARD, type CardDetails } from '../../../../cards/catalog'

/** The card `call` showed, if it showed one. */
export const shownCard = ({ name, status, details }: ToolCall) =>
  name === SHOW_CARD &&
  status === 'done' &&
  typeof details === 'object' &&
  details !== null &&
  'spec' in details
    ? (details as CardDetails)
    : undefined
