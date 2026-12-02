import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { ServerFieldsProps } from './types'

/**
 * The owner's own service: its address, and its token, write-only like
 * every secret here, so a saved one shows only as Saved, with Remove.
 */
export const ServerFields = ({
  id,
  url,
  token,
  tokenSaved,
  disabled,
  onUrl,
  onToken,
  onRemoveToken,
}: ServerFieldsProps) => (
  <FieldGroup className="gap-4">
    <Field>
      <FieldLabel htmlFor={`${id}-url`}>Address</FieldLabel>
      <Input
        id={`${id}-url`}
        type="url"
        inputMode="url"
        spellCheck={false}
        className="font-mono"
        placeholder="http://127.0.0.1:4330"
        value={url}
        disabled={disabled}
        onChange={(event) => onUrl(event.target.value)}
      />
    </Field>
    <Field>
      <FieldLabel htmlFor={`${id}-token`}>
        Token
        <span className="font-normal text-muted-foreground">Optional</span>
      </FieldLabel>
      <div className="flex gap-2">
        <Input
          id={`${id}-token`}
          type="password"
          // Keeps the browser from filling in a saved password.
          autoComplete="new-password"
          placeholder={tokenSaved ? 'Saved' : 'None'}
          value={token}
          disabled={disabled}
          onChange={(event) => onToken(event.target.value)}
        />
        {tokenSaved && !disabled && (
          <Button type="button" variant="outline" onClick={onRemoveToken}>
            Remove
          </Button>
        )}
      </div>
      <FieldDescription>
        Sent as a bearer token, if the service asks for one.
      </FieldDescription>
    </Field>
  </FieldGroup>
)
