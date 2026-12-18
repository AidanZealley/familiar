import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import { DrawerClose, DrawerFooter } from '@/components/ui/drawer'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { workspace } from '@/lib/familiar'
import { webhooksQuery } from '../../query'
import type { AddWebhookFormProps } from './types'

export const AddWebhookForm = ({ onAdded }: AddWebhookFormProps) => {
  const id = useId()
  const client = useQueryClient()
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: () => workspace.webhooks.add(name),
    onSuccess: async (webhook) => {
      // Its page shows only once the list has it.
      await client.invalidateQueries({ queryKey: webhooksQuery.queryKey })
      onAdded(webhook.id)
    },
  })

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate()
      }}
    >
      <FieldGroup className="flex-1 overflow-y-auto p-4">
        <Field data-invalid={add.isError || undefined}>
          <FieldLabel htmlFor={id}>Name</FieldLabel>
          <Input
            id={id}
            autoComplete="off"
            placeholder="GitHub"
            maxLength={80}
            aria-invalid={add.isError || undefined}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <FieldDescription>The app you're connecting.</FieldDescription>
          <FieldError>{add.error?.message}</FieldError>
        </Field>
      </FieldGroup>
      <DrawerFooter>
        <LoadingButton
          type="submit"
          isLoading={add.isPending}
          disabled={!name.trim()}
        >
          Add webhook
        </LoadingButton>
        <DrawerClose render={<Button variant="outline" />}>Cancel</DrawerClose>
      </DrawerFooter>
    </form>
  )
}
