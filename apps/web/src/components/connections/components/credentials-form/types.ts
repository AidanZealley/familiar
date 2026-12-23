import type { ConnectionInfo } from '@familiar-ai/client'

export type CredentialsFormProps = {
  connection: Extract<ConnectionInfo, { kind: 'plugin' }>
  onDone(): void
}
