import type { JsonValue } from '@earendil-works/chord/json'
import type { Message } from '@earendil-works/pi-ai'
import type { JsonObject } from '@earendil-works/pi-durable'
import type { FileRef } from './types.ts'

/**
 * Where a tool result's details keep the files the tool attached for the
 * person. Only core writes it (see `withServices`), and an MCP server's
 * results have no details, so none can claim a file.
 */
const ATTACHED = 'familiar.files'

/** `details` with `files` attached. Details that aren't an object give way to them. */
export const withAttached = (
  details: JsonValue | undefined,
  files: readonly FileRef[],
): JsonObject => ({
  ...(typeof details === 'object' &&
    details !== null &&
    !Array.isArray(details) &&
    (details as JsonObject)),
  [ATTACHED]: files.map(({ id, name, size }) => ({ id, name, size })),
})

/** The files the tools in `messages` attached for the person, in order. */
export const filesForPerson = (messages: readonly Message[]): FileRef[] =>
  messages.flatMap((message) =>
    message.role === 'toolResult'
      ? ((message.details as { [ATTACHED]?: FileRef[] } | null | undefined)?.[
          ATTACHED
        ] ?? [])
      : [],
  )
