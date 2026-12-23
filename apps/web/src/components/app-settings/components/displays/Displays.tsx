import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CopyText } from '@/components/copy-text'
import { SettingsDrawer } from '@/components/settings-drawer'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldTitle } from '@/components/ui/field'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item'
import { displaysQuery } from '@/lib/displays'
import { DisplayForm } from './components/display-form'

/** The home's displays, and open screens to add by the number each shows. */
export const Displays = () => {
  // Screens come and go by themselves.
  const { data } = useQuery({ ...displaysQuery, refetchInterval: 2000 })
  /** The screen whose form is open. */
  const [open, setOpen] = useState<string>()
  const { displays = [], waiting = [], rooms = [] } = data ?? {}
  const display = displays.find(({ id }) => id === open)

  return (
    <div className="flex flex-col gap-8">
      <Field>
        <FieldTitle>Add a display</FieldTitle>
        <FieldDescription>
          Open this address on the screen. It shows a number, and appears here.
        </FieldDescription>
        <CopyText text={`${window.location.origin}/display`} label="address" />
        {waiting.length > 0 && (
          <ItemGroup className="gap-1.5">
            {waiting.map(({ id, code }) => (
              <Item key={id} variant="outline" size="xs">
                <ItemContent>
                  <ItemTitle className="text-sm tabular-nums">
                    New screen {code}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    size="sm"
                    aria-label={`Add screen ${code}`}
                    onClick={() => setOpen(id)}
                  >
                    Add
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </Field>

      {displays.length > 0 && (
        <Field>
          <FieldTitle>Your displays</FieldTitle>
          <ItemGroup className="gap-1.5">
            {displays.map(({ id, name, location, online }) => (
              <Item
                key={id}
                variant="outline"
                size="xs"
                className="text-left hover:bg-muted"
                render={<button type="button" onClick={() => setOpen(id)} />}
              >
                <ItemContent className="min-w-0">
                  <ItemTitle className="text-sm">{name}</ItemTitle>
                  <ItemDescription>{location}</ItemDescription>
                </ItemContent>
                <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <StatusDot tone={online ? 'ok' : 'off'} />
                  {online ? 'On' : 'Off'}
                </span>
              </Item>
            ))}
          </ItemGroup>
        </Field>
      )}

      <SettingsDrawer
        open={open !== undefined}
        onClose={() => setOpen(undefined)}
        title={display?.name ?? 'Add a display'}
        description="Familiars go by these when you ask them to use it."
      >
        {open && (
          <DisplayForm
            key={open}
            id={open}
            name={display?.name}
            location={display?.location}
            rooms={rooms}
            added={!!display}
            onDone={() => setOpen(undefined)}
          />
        )}
      </SettingsDrawer>
    </div>
  )
}
