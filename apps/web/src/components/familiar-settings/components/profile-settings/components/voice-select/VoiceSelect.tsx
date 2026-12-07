import { CaretDownIcon } from '@phosphor-icons/react'
import type { SyntheticEvent } from 'react'
import { SpeakButton } from '@/components/speak-button'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { VoiceSelectProps } from './types'

/** The default's value: the menu's values are text. */
const DEFAULT = ''

/** Keeps a sample's tap from choosing its voice or closing the menu. */
const own = (event: SyntheticEvent) => event.stopPropagation()

/**
 * A voice, or the service's default, each with a sample to hear before
 * choosing it. A chosen voice the service no longer offers stays listed.
 */
export const VoiceSelect = ({
  voices,
  value,
  onChange,
  sample,
  disabled,
}: VoiceSelectProps) => {
  const options =
    value && !voices.some((voice) => voice.id === value)
      ? [...voices, { id: value, name: `${value} (not offered)` }]
      : voices
  const rows = [{ id: DEFAULT, name: 'Service default' }, ...options]

  return (
    // Its own box: the field stretches its children.
    <div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" className="min-w-40 justify-between" />
          }
          disabled={disabled}
        >
          {rows.find((row) => row.id === (value ?? DEFAULT))?.name}
          <CaretDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-56">
          {voices.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              Your voice service doesn’t list its voices.
            </p>
          )}
          <DropdownMenuRadioGroup
            value={value ?? DEFAULT}
            onValueChange={(id: string) => onChange(id || null)}
          >
            {rows.map((row) => (
              <DropdownMenuRadioItem
                key={row.id}
                value={row.id}
                closeOnClick
                className="py-1"
              >
                {row.name}
                <span
                  className="ml-auto"
                  onClick={own}
                  onPointerDown={own}
                  onPointerUp={own}
                  onMouseUp={own}
                  onKeyDown={own}
                >
                  <SpeakButton
                    sayingKey={`sample:${row.id}`}
                    request={{
                      text: sample,
                      ...(row.id && { voice: row.id }),
                    }}
                    label={`Hear ${row.name}`}
                    className="text-muted-foreground"
                  />
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
