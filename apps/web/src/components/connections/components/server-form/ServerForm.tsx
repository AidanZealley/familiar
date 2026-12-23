import type { McpServer } from '@familiar-ai/client'
import { useMutation } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import { DrawerClose, DrawerFooter } from '@/components/ui/drawer'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { workspace } from '@/lib/familiar'
import type { ServerFormProps } from './types'

type Errors = Partial<Record<'name' | 'url' | 'command', string>>

/**
 * Checks what the owner can fix field by field; the server checks the rest,
 * and its reason shows below the form. The name rule is core's server
 * schema's, whose own message isn't written for the owner.
 */
function read(
  form: FormData,
  type: 'http' | 'stdio',
  auth: 'none' | 'bearer',
): { server: McpServer } | { errors: Errors } {
  const text = (key: string) => String(form.get(key) ?? '').trim()
  const name = text('name')
  const transport: McpServer['transport'] =
    type === 'http'
      ? { type, url: text('url'), auth: { type: auth } }
      : {
          type,
          command: text('command'),
          args: String(form.get('args') ?? '')
            .split(/\r?\n/)
            .filter((arg) => arg !== ''),
        }
  const errors: Errors = {}
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
    errors.name =
      'Start with a lowercase letter, then use lowercase letters, digits and hyphens, up to 32.'
  }
  if (transport.type === 'http' && !URL.canParse(transport.url)) {
    errors.url =
      'Enter a full address, such as http://homeassistant.local:8123/api/mcp.'
  }
  if (transport.type === 'stdio' && !transport.command) {
    errors.command = 'Enter the program to run.'
  }
  return Object.keys(errors).length
    ? { errors }
    : { server: { name, transport } }
}

/** Adds the server, then its token; resolves with why the token failed. */
async function addServer(server: McpServer, token: string) {
  await workspace.mcp.add(server)
  if (!token) {
    return undefined
  }
  // The server exists now, so a failed token is retried from Edit, not here.
  try {
    await workspace.connections.setSecret(
      { kind: 'mcp', name: server.name },
      'token',
      token,
    )
  } catch (failure) {
    return `${server.name} was added, but its token wasn't saved: ${(failure as Error).message}`
  }
}

/** Saves the transport first: a new origin deletes the token saved for the old. */
async function editServer({ name, transport }: McpServer, token: string) {
  await workspace.mcp.setTransport(name, transport)
  if (token) {
    await workspace.connections.setSecret({ kind: 'mcp', name }, 'token', token)
  }
  return undefined
}

/**
 * Adds a server, or edits everything about one but its name. A saved token is
 * never shown; leaving its field empty keeps it.
 */
export const ServerForm = ({
  connection,
  error: initialError,
  onSaved,
}: ServerFormProps) => {
  const id = useId()
  const saved = connection?.transport
  const http = saved?.type === 'http' ? saved : undefined
  const stdio = saved?.type === 'stdio' ? saved : undefined
  const tokenSet = connection?.secrets.some((secret) => secret.set)
  const [transport, setTransport] = useState<'http' | 'stdio'>(
    connection?.transport.type ?? 'http',
  )
  const [auth, setAuth] = useState<'none' | 'bearer'>(http?.auth.type ?? 'none')
  const [errors, setErrors] = useState<Errors>({})
  const save = useMutation({
    mutationKey: ['connections'],
    mutationFn: ({ server, token }: { server: McpServer; token: string }) =>
      connection ? editServer(server, token) : addServer(server, token),
    onSuccess: (tokenError, { server }) => onSaved(server.name, tokenError),
  })
  const error = save.isIdle ? initialError : save.error?.message

  const submit = (form: FormData) => {
    const result = read(form, transport, auth)
    if ('errors' in result) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate({
      server: result.server,
      token: String(form.get('token') ?? '').trim(),
    })
  }

  const field = (key: keyof Errors) => ({
    'data-invalid': Boolean(errors[key]) || undefined,
  })
  const input = (key: keyof Errors) => ({
    id: `${id}-${key}`,
    name: key,
    autoComplete: 'off',
    spellCheck: false,
    'aria-invalid': Boolean(errors[key]) || undefined,
  })

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        submit(new FormData(event.currentTarget))
      }}
    >
      <FieldGroup className="flex-1 overflow-y-auto p-4">
        <Field {...field('name')}>
          <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
          <Input
            {...input('name')}
            className="font-mono"
            defaultValue={connection?.name}
            readOnly={Boolean(connection)}
            placeholder="home-assistant"
          />
          <FieldDescription>
            Used in its tools' names, and can't be changed
            {connection ? '' : ' later'}.
          </FieldDescription>
          <FieldError>{errors.name}</FieldError>
        </Field>
        <FieldSet>
          <FieldLegend variant="label">Runs</FieldLegend>
          <RadioGroup value={transport} onValueChange={setTransport}>
            <Field orientation="horizontal">
              <RadioGroupItem value="http" id={`${id}-http`} />
              <FieldLabel htmlFor={`${id}-http`}>Over HTTP</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="stdio" id={`${id}-stdio`} />
              <FieldLabel htmlFor={`${id}-stdio`}>
                As a command on this machine
              </FieldLabel>
            </Field>
          </RadioGroup>
        </FieldSet>
        {transport === 'http' ? (
          <>
            <Field {...field('url')}>
              <FieldLabel htmlFor={`${id}-url`}>URL</FieldLabel>
              <Input
                {...input('url')}
                type="url"
                inputMode="url"
                className="font-mono"
                defaultValue={http?.url}
                placeholder="http://homeassistant.local:8123/api/mcp"
              />
              <FieldDescription>
                Local, LAN and tailnet addresses work.
              </FieldDescription>
              <FieldError>{errors.url}</FieldError>
            </Field>
            <FieldSet>
              <FieldLegend variant="label">Sign-in</FieldLegend>
              <RadioGroup value={auth} onValueChange={setAuth}>
                <Field orientation="horizontal">
                  <RadioGroupItem value="none" id={`${id}-none`} />
                  <FieldLabel htmlFor={`${id}-none`}>None</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem value="bearer" id={`${id}-bearer`} />
                  <FieldLabel htmlFor={`${id}-bearer`}>Bearer token</FieldLabel>
                </Field>
              </RadioGroup>
            </FieldSet>
            {auth === 'bearer' && (
              <Field>
                <FieldLabel htmlFor={`${id}-token`}>
                  Token
                  {connection && (
                    <Badge variant={tokenSet ? 'secondary' : 'outline'}>
                      {tokenSet ? 'Set' : 'Not set'}
                    </Badge>
                  )}
                </FieldLabel>
                <Input
                  id={`${id}-token`}
                  name="token"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={
                    tokenSet
                      ? 'Enter a new one to replace it'
                      : 'Optional: you can add it later'
                  }
                />
                <FieldDescription>
                  Sent only to this URL, and never shown again.
                  {tokenSet &&
                    ' If you change the host or port, enter it again.'}
                </FieldDescription>
              </Field>
            )}
          </>
        ) : (
          <>
            <Field {...field('command')}>
              <FieldLabel htmlFor={`${id}-command`}>Command</FieldLabel>
              <Input
                {...input('command')}
                className="font-mono"
                defaultValue={stdio?.command}
                placeholder="uvx"
              />
              <FieldDescription>
                Runs as the Familiar service's user. Prefer an absolute path.
              </FieldDescription>
              <FieldError>{errors.command}</FieldError>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-args`}>Arguments</FieldLabel>
              <Textarea
                id={`${id}-args`}
                name="args"
                rows={3}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                defaultValue={stdio?.args.join('\n')}
                placeholder="mcp-server-time"
              />
              <FieldDescription>
                One per line, passed as they are without a shell. They're saved
                and shown here, so keep secrets out of them.
              </FieldDescription>
            </Field>
          </>
        )}
        <FieldError>{error}</FieldError>
      </FieldGroup>
      <DrawerFooter>
        <LoadingButton type="submit" isLoading={save.isPending}>
          {connection ? 'Save' : 'Add server'}
        </LoadingButton>
        <DrawerClose render={<Button variant="outline" />}>Cancel</DrawerClose>
      </DrawerFooter>
    </form>
  )
}
