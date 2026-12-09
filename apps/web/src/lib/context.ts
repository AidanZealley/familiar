import type { ContextPart, ContextUse } from '@familiar-ai/client'

/**
 * What the Context settings draw of a `ContextUse`: its parts as the bar's
 * segments, and the gap between what they sum to and what the provider
 * counted.
 */

/** One segment of the bar: a part, or one MCP server. */
export type ContextSegment = {
  /** A key for the chart: the part's kind, or `mcp` and its position. */
  key: string
  kind: ContextPart['kind']
  label: string
  tokens: number
  /** An MCP server's mode. */
  mode?: Extract<ContextPart, { kind: 'mcp' }>['mode']
}

const LABELS: Record<Exclude<ContextPart['kind'], 'mcp'>, string> = {
  system: 'System prompt',
  memory: 'Memory notes',
  tools: 'Built-in tools',
  summary: 'Compaction summary',
  messages: 'Messages',
  toolResults: 'Tool results',
  images: 'Images',
}

/** The parts that hold anything, in the order core gives them. */
export const contextSegments = ({ parts }: ContextUse): ContextSegment[] =>
  parts
    .filter(({ tokens }) => tokens > 0)
    .map((part, i): ContextSegment =>
      part.kind === 'mcp'
        ? {
            key: `mcp${i}`,
            kind: 'mcp',
            label: part.server,
            tokens: part.tokens,
            mode: part.mode,
          }
        : {
            key: part.kind,
            kind: part.kind,
            label: LABELS[part.kind],
            tokens: part.tokens,
          },
    )

/**
 * What the newest request carried beyond the parts: what `beforeRequest`
 * hooks add, mostly recall notes. Nothing if the parts are the larger,
 * as when the conversation has grown since that request.
 */
export const extrasOf = ({ measured, estimated }: ContextUse) =>
  measured ? Math.max(0, measured.tokens - estimated) : 0

/** An MCP server's mode in words. */
export const modeLabel = (mode: NonNullable<ContextSegment['mode']>) =>
  mode === 'code' ? 'code mode' : 'eager'

/** Chart colour (1 to 8) for each kind of part, in the order they stack. */
export const PART_COLOURS: Record<ContextPart['kind'], number> = {
  system: 1,
  memory: 2,
  tools: 3,
  mcp: 4,
  summary: 5,
  messages: 6,
  toolResults: 7,
  images: 8,
}
