import { useMutation, useQuery } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { SettingsFooter } from '@/components/settings-footer'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { queryClient, workspace } from '@/lib/familiar'
import {
  saveFamiliarVoice,
  voiceChoicesQuery,
  type VoiceChoices,
} from '@/lib/voice'
import { PortraitPicker } from './components/portrait-picker'
import { VoiceField } from './components/voice-field'
import type { ProfileSettingsProps } from './types'

/**
 * Its name, voice, persona and portrait. Edits are a draft until saved; an
 * empty persona saves as the default one, and its own character as the
 * portrait its ID generates. The daemon keeps the voice apart from the
 * rest.
 */
export const ProfileSettings = ({ familiar }: ProfileSettingsProps) => {
  const id = useId()
  const [name, setName] = useState(familiar.name)
  const [persona, setPersona] = useState(familiar.persona ?? '')
  const [avatar, setAvatar] = useState(familiar.avatar ?? null)
  const loaded = useQuery(voiceChoicesQuery)
  const choices: VoiceChoices | undefined = loaded.isError
    ? { kind: 'broken', problem: loaded.error.message }
    : loaded.data
  const savedVoice =
    choices?.kind === 'ready' ? (choices.chosen[familiar.id] ?? null) : null
  // Unset until picked, so it follows the saved one.
  const [pickedVoice, setPickedVoice] = useState<string | null>()
  const voice = pickedVoice === undefined ? savedVoice : pickedVoice
  const voiceChanged = pickedVoice !== undefined && pickedVoice !== savedVoice
  const save = useMutation({
    mutationKey: ['familiar', familiar.id],
    mutationFn: async () => {
      if (voiceChanged) {
        await saveFamiliarVoice(familiar.id, pickedVoice)
        await queryClient.invalidateQueries(voiceChoicesQuery)
        setPickedVoice(undefined)
      }
      await workspace.familiars.update(familiar.id, {
        name: name.trim(),
        persona: persona.trim() || null,
        avatar,
      })
    },
  })
  const changed =
    name.trim() !== familiar.name ||
    (persona.trim() || undefined) !== familiar.persona ||
    (avatar ?? undefined) !== familiar.avatar ||
    voiceChanged

  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <FieldGroup className="flex-1 gap-6">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <VoiceField
          choices={choices}
          value={voice}
          onChange={setPickedVoice}
          name={familiar.name}
        />
        <Field>
          <FieldLabel htmlFor={`${id}-persona`}>Persona</FieldLabel>
          <FieldDescription>
            Who {familiar.name} is, written to it as “You…”, after its name.
            Leave it empty for the default.
          </FieldDescription>
          <Textarea
            id={`${id}-persona`}
            value={persona}
            placeholder="You keep the household running: the shopping, the heating and the reminders. Warm, brief and practical."
            onChange={(event) => setPersona(event.target.value)}
            className="min-h-32 text-sm"
          />
        </Field>
        <Field>
          <FieldLabel>Portrait</FieldLabel>
          <PortraitPicker
            familiar={familiar}
            value={avatar}
            onChange={setAvatar}
          />
        </Field>
        <FieldError>{save.error?.message}</FieldError>
        <SettingsFooter
          saving={save.isPending}
          canSave={changed && !!name.trim()}
          onDiscard={
            changed
              ? () => {
                  setName(familiar.name)
                  setPersona(familiar.persona ?? '')
                  setAvatar(familiar.avatar ?? null)
                  setPickedVoice(undefined)
                }
              : undefined
          }
        />
      </FieldGroup>
    </form>
  )
}
