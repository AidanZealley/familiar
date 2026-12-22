import type { JsonObject } from '@familiar-ai/client'

/** A tap whose tool asks before it runs. */
export type Ask = {
  tool: string
  args: JsonObject
  answer: (approved: boolean) => void
}

export type RunApprovalProps = {
  ask: Ask
}
