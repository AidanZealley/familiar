import { Autocomplete } from '@base-ui/react/autocomplete'
import { useMutation } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { LoadingButton } from '@/components/loading-button'
import { Button } from '@/components/ui/button'
import {
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { DrawerClose, DrawerFooter } from '@/components/ui/drawer'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { displaysQuery, removeDisplay, saveDisplay } from '@/lib/displays'
import type { DisplayFormProps } from './types'

/** What a display is called and where it is: to add it, or change it later. */
export const DisplayForm = ({
  id,
  name: savedName = '',
  location: savedLocation = '',
  rooms,
  added,
  onDone,
}: DisplayFormProps) => {
  const field = useId()
  const [name, setName] = useState(savedName)
  const [location, setLocation] = useState(savedLocation)
  const save = useMutation({
    mutationKey: displaysQuery.queryKey,
    mutationFn: () => saveDisplay(id, { name, location }),
    onSuccess: onDone,
  })
  const remove = useMutation({
    mutationKey: displaysQuery.queryKey,
    mutationFn: () => removeDisplay(id),
    onSuccess: onDone,
  })
  const error = save.error ?? remove.error

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <FieldGroup className="flex-1 overflow-y-auto p-4">
        <Field>
          <FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
          <Input
            id={`${field}-name`}
            autoComplete="off"
            placeholder="Kitchen TV"
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <FieldDescription>What you'd call it out loud.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${field}-location`}>Location</FieldLabel>
          {/* Any words will do: the rooms only save typing them. */}
          <Autocomplete.Root
            items={rooms}
            value={location}
            onValueChange={setLocation}
            openOnInputClick
          >
            <ComboboxInput
              id={`${field}-location`}
              autoComplete="off"
              placeholder="Kitchen"
              maxLength={100}
              showTrigger={rooms.length > 0}
            />
            <ComboboxContent className="data-empty:hidden">
              <ComboboxList>
                {(room: string) => (
                  <ComboboxItem key={room} value={room}>
                    {room}
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Autocomplete.Root>
          <FieldDescription>
            {rooms.length
              ? 'Choose a room with a voice device to talk from the display.'
              : 'The same as its area in Home Assistant, if you use it.'}
          </FieldDescription>
        </Field>
        <FieldError>{error?.message}</FieldError>
      </FieldGroup>
      <DrawerFooter>
        <LoadingButton
          type="submit"
          isLoading={save.isPending}
          disabled={!name.trim() || !location.trim()}
        >
          {added ? 'Save' : 'Add display'}
        </LoadingButton>
        {added && (
          <LoadingButton
            type="button"
            variant="destructive"
            isLoading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Remove
          </LoadingButton>
        )}
        <DrawerClose render={<Button variant="outline" />}>Cancel</DrawerClose>
      </DrawerFooter>
    </form>
  )
}
