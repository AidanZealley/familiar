export type ServerFieldsProps = {
  /** The form's id, which the fields' ids extend. */
  id: string
  url: string
  /** A new token; empty keeps the saved one. */
  token: string
  /** A token is saved, and not marked for removal. */
  tokenSaved: boolean
  disabled: boolean
  onUrl: (url: string) => void
  onToken: (token: string) => void
  onRemoveToken: () => void
}
