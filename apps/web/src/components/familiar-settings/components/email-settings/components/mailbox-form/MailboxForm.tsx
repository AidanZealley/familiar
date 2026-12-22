import { emailProvider, refusedMailbox } from '@familiar-ai/email/providers'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { mailboxQuery, saveMailbox } from '@/lib/email'
import type { MailboxFormProps } from './types'

/**
 * A mailbox's details, which saving tries first. A known provider's server
 * and username come from the address; any other's are asked for. A saved
 * password is never shown, and is needed again for a new server or username.
 */
export const MailboxForm = ({ familiar, saved, onDone }: MailboxFormProps) => {
  const id = useId()
  const queryClient = useQueryClient()
  const [address, setAddress] = useState(saved?.address ?? '')
  const [password, setPassword] = useState('')
  const [server, setServer] = useState(saved?.server ?? '')
  const [port, setPort] = useState(String(saved?.port ?? 993))
  // The address, until it's given its own.
  const [ownUsername, setOwnUsername] = useState(saved?.username)
  const save = useMutation({
    mutationFn: (mailbox: Parameters<typeof saveMailbox>[1]) =>
      saveMailbox(familiar.id, mailbox),
    onSuccess: (_, { password: _password, ...details }) => {
      queryClient.setQueryData(mailboxQuery(familiar.id).queryKey, details)
      onDone()
    },
  })

  const trimmed = address.trim()
  const provider = emailProvider(trimmed)
  const refusedAddress = refusedMailbox(trimmed)
  // The server's fields stay while it's what's refused, to change it.
  const refused =
    refusedAddress ?? (provider ? undefined : refusedMailbox(trimmed, server))
  const details = provider
    ? {
        address: trimmed,
        server: provider.server,
        port: provider.port,
        username: provider.username(trimmed),
      }
    : {
        address: trimmed,
        server: server.trim().toLowerCase(),
        port: Number(port),
        username: (ownUsername ?? address).trim(),
      }
  const keepsPassword =
    saved?.server === details.server &&
    saved.port === details.port &&
    saved.username === details.username

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({ ...details, password: password || undefined })
      }}
    >
      <p className="text-sm text-muted-foreground">
        Give {familiar.name} a mailbox of its own rather than yours: it can read
        everything in it.
      </p>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-address`}>Email address</FieldLabel>
          <Input
            id={`${id}-address`}
            type="email"
            autoComplete="off"
            required
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
          <FieldError>{refused}</FieldError>
        </Field>
        {!provider && !refusedAddress && /@.+\../.test(trimmed) && (
          <>
            <div className="flex gap-3">
              <Field>
                <FieldLabel htmlFor={`${id}-server`}>IMAP server</FieldLabel>
                <Input
                  id={`${id}-server`}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="imap.example.com"
                  required
                  value={server}
                  onChange={(event) => setServer(event.target.value)}
                />
              </Field>
              <Field className="w-24 shrink-0">
                <FieldLabel htmlFor={`${id}-port`}>Port</FieldLabel>
                <Input
                  id={`${id}-port`}
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={port}
                  onChange={(event) => setPort(event.target.value)}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`${id}-username`}>Username</FieldLabel>
              <Input
                id={`${id}-username`}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                required
                value={ownUsername ?? address}
                onChange={(event) => setOwnUsername(event.target.value)}
              />
            </Field>
          </>
        )}
        <Field>
          <FieldLabel htmlFor={`${id}-password`}>
            {provider ? 'App password' : 'Password'}
          </FieldLabel>
          <Input
            id={`${id}-password`}
            type="password"
            // Keeps the browser from filling in a saved password.
            autoComplete="new-password"
            placeholder={keepsPassword ? 'Saved' : ''}
            required={!keepsPassword}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {provider && (
            <FieldDescription>
              {provider.name} needs one made for this, not the account's own
              password.{' '}
              <a
                href={provider.appPasswordUrl}
                target="_blank"
                rel="noreferrer"
              >
                Create an app password
              </a>
            </FieldDescription>
          )}
        </Field>
      </FieldGroup>
      <FieldError>{save.error?.message}</FieldError>
      <div className="flex gap-2">
        <LoadingButton
          type="submit"
          isLoading={save.isPending}
          disabled={!!refused}
        >
          Save mailbox
        </LoadingButton>
        {saved && (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={onDone}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}
