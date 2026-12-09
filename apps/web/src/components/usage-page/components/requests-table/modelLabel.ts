import type { UsageRequest } from '@familiar-ai/client'
import { LEVEL_NAMES } from '@/lib/models'

/** The model, and its reasoning level when it reasoned: `gpt-6-luna · Medium`. */
export const modelLabel = ({ model, thinkingLevel }: UsageRequest) =>
  thinkingLevel && thinkingLevel !== 'off'
    ? `${model} · ${LEVEL_NAMES[thinkingLevel]}`
    : model
