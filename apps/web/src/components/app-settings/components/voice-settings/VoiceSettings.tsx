import { useMutation, useQuery } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { SettingsFooter } from '@/components/settings-footer'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { queryClient } from '@/lib/familiar'
import { providerKeysQuery } from '@/lib/providers'
import {
  saveVoice,
  testVoice,
  voiceQuery,
  type VoiceChange,
  type VoiceState,
} from '@/lib/voice'
import type { VoiceSettingsProps } from './types'

type Draft = {
  on: boolean
  kind: 'openrouter' | 'server'
  url: string
  /** A new token; empty keeps the saved one. */
  token: string
  removeToken: boolean
}

const draftOf = ({ setting }: VoiceState): Draft => ({
  on: setting.kind !== 'off',
  kind: setting.kind === 'server' ? 'server' : 'openrouter',
  url: setting.kind === 'server' ? setting.url : '',
  token: '',
  removeToken: false,
})

const changeOf = (draft: Draft): VoiceChange =>
  !draft.on
    ? { kind: 'off' }
    : draft.kind === 'openrouter'
      ? { kind: 'openrouter' }
      : {
          kind: 'server',
          url: draft.url.trim(),
          ...(draft.token.trim()
            ? { token: draft.token.trim() }
            : draft.removeToken && { token: null }),
        }

/**
 * Where dictation and reading aloud go: OpenRouter, with the key its models
 * use, or the owner's own service. A draft until saved; the test tries
 * what's saved.
 */
export const VoiceSettings = ({ voice }: VoiceSettingsProps) => {
  const id = useId()
  const [draft, setDraft] = useState(() => draftOf(voice))
  const edit = (change: Partial<Draft>) => setDraft({ ...draft, ...change })
  const save = useMutation({
    mutationFn: () => saveVoice(changeOf(draft)),
    onSuccess: (saved) => {
      queryClient.setQueryData(voiceQuery.queryKey, saved)
      setDraft(draftOf(saved))
      test.reset()
    },
  })
  const test = useMutation({ mutationFn: testVoice })
  const { data: keys } = useQuery(providerKeysQuery)
  // Unknown where the host keeps its models' keys itself.
  const openrouterKey = keys?.find(({ id }) => id === 'openrouter')?.set

  const saved = JSON.stringify(changeOf(draftOf(voice)))
  const changed = JSON.stringify(changeOf(draft)) !== saved
  const valid =
    !draft.on || draft.kind === 'openrouter' || URL.canParse(draft.url.trim())
  const { setting, fixed } = voice
  const hasToken = setting.kind === 'server' && setting.hasToken

  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <FieldGroup className="flex-1 gap-6">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`${id}-on`}>Voice</FieldLabel>
            <FieldDescription>
              A microphone in the composer, and a speaker beside each reply.
            </FieldDescription>
          </FieldContent>
          <Switch
            id={`${id}-on`}
            checked={draft.on}
            disabled={fixed}
            onCheckedChange={(on) => edit({ on })}
          />
        </Field>

        {draft.on && (
          <RadioGroup
            value={draft.kind}
            onValueChange={(kind) => edit({ kind: kind as Draft['kind'] })}
            disabled={fixed}
          >
            <Field orientation="horizontal">
              <RadioGroupItem value="openrouter" id={`${id}-openrouter`} />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-openrouter`}>OpenRouter</FieldLabel>
                <FieldDescription>
                  With xAI&rsquo;s voice.{' '}
                  {openrouterKey === false ? (
                    <span className="text-destructive">
                      Add an OpenRouter key in Providers first.
                    </span>
                  ) : openrouterKey ? (
                    'Uses your OpenRouter key from Providers.'
                  ) : (
                    'Uses the OpenRouter key in Providers.'
                  )}
                </FieldDescription>
              </FieldContent>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem value="server" id={`${id}-server`} />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-server`}>
                  Your own service
                </FieldLabel>
                <FieldDescription>
                  Anything with OpenAI&rsquo;s audio API, such as lipservice or
                  Speaches.
                </FieldDescription>
              </FieldContent>
            </Field>
          </RadioGroup>
        )}

        {draft.on && draft.kind === 'server' && (
          <>
            <Field>
              <FieldLabel htmlFor={`${id}-url`}>Address</FieldLabel>
              <Input
                id={`${id}-url`}
                type="url"
                inputMode="url"
                placeholder="http://127.0.0.1:4330"
                value={draft.url}
                disabled={fixed}
                onChange={(event) => edit({ url: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-token`}>Token</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id={`${id}-token`}
                  type="password"
                  autoComplete="off"
                  placeholder={
                    hasToken && !draft.removeToken ? 'Saved' : 'None'
                  }
                  value={draft.token}
                  disabled={fixed}
                  onChange={(event) =>
                    edit({ token: event.target.value, removeToken: false })
                  }
                />
                {hasToken && !draft.removeToken && !fixed && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => edit({ token: '', removeToken: true })}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <FieldDescription>
                Sent as a bearer token, if the service asks for one.
              </FieldDescription>
            </Field>
          </>
        )}

        {fixed && (
          <FieldDescription>
            Set by <code>FAMILIAR_VOICE_URL</code> where Familiar runs.
          </FieldDescription>
        )}

        {setting.kind !== 'off' && !changed && (
          <Field>
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={!voice.ready || test.isPending}
                onClick={() => test.mutate()}
              >
                {test.isPending ? 'Testing…' : 'Test'}
              </Button>
              <p className="text-sm text-muted-foreground" role="status">
                {!voice.ready
                  ? voice.problem
                  : test.data !== undefined
                    ? `Heard: “${test.data}”`
                    : 'Says a sentence, then listens to it.'}
              </p>
            </div>
            <FieldError>{test.error?.message}</FieldError>
          </Field>
        )}

        <FieldError>{save.error?.message}</FieldError>
        <SettingsFooter
          canSave={changed && valid && !fixed && !save.isPending}
          onDiscard={changed ? () => setDraft(draftOf(voice)) : undefined}
        />
      </FieldGroup>
    </form>
  )
}
