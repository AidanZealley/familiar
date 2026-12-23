import type { McpConnectionInfo } from '@familiar-ai/client'

export type ServerFormProps = {
  /** The server to edit; without one, the form adds a server. */
  connection?: McpConnectionInfo
  /** Why the form opened, such as a token that failed to save. */
  error?: string
  /** With why an added server's token wasn't saved, if it wasn't. */
  onSaved(name: string, tokenError?: string): void
}
