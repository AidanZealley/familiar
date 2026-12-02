import { cn } from 'cn'
import { LockSimpleIcon } from '@phosphor-icons/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useId, useState, type FormEvent } from 'react'
import { ChoiceCard } from '@/components/choice-card'
import { SettingsFooter } from '@/components/settings-footer'
import { Badge } from '@/components/ui/badge'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { RadioGroup } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { queryClient } from '@/lib/familiar'
import { providerKeysQuery } from '@/lib/providers'
import {
  saveVoice,
  testVoice,
  voiceQuery,
  type VoiceChange,
  type VoiceService,
  type VoiceState,
} from '@/lib/voice'
import { ServerFields } from './components/server-fields'
import { VoiceTest } from './components/voice-test'
import type { VoiceSettingsProps } from './types'

type Draft = {
  on: boolean
  service: VoiceService
  url: string
  /** A new token; empty keeps the saved one. */
  token: string
  removeToken: boolean
}

const draftOf = ({ setting }: VoiceState): Draft => ({
  on: setting.on,
  service: setting.service,
  url: setting.server.url ?? '',
  token: '',
  removeToken: false,
})

// Every service's details go with each save, so none is lost by choosing
// another or turning voice off.
const changeOf = (draft: Draft): VoiceChange => ({
  on: draft.on,
  service: draft.service,
  server: {
    url: draft.url.trim(),
    ...(draft.token.trim()
      ? { token: draft.token.trim() }
      : draft.removeToken && { token: null }),
  },
})

/** To Providers, where OpenRouter's key is kept, in the same dialog. */
const providersLink = (
  <Link
    to="."
    search={(prev) => ({ ...prev, category: 'providers' })}
    state={(prev) => prev}
    replace
  >
    Providers
  </Link>
)

/**
 * Where dictation and reading aloud go: OpenRouter, with the key its models
 * use, or the owner's own service. Each is a card, and the chosen one holds
 * what it needs and its test. A draft until saved; the test tries what's
 * saved.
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
  const url = draft.url.trim()
  // Your own service needs an address to be used; one kept for later needn't.
  const valid =
    url === '' ? !(draft.on && draft.service === 'server') : URL.canParse(url)
  const { setting, fixed } = voice
  const hasToken = setting.server.hasToken
  // In the saved service's card, while it's chosen and on.
  const testHere = (service: VoiceService) =>
    draft.on &&
    setting.on &&
    draft.service === service &&
    setting.service === service && (
      <VoiceTest voice={voice} changed={changed} test={test} />
    )

  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <FieldGroup className="flex-1 gap-6">
        {fixed && (
          <p className="flex items-start gap-2 bg-muted/50 px-3 py-2.5 text-xs/relaxed text-muted-foreground">
            <LockSimpleIcon className="mt-0.5 size-4 shrink-0" />
            <span>
              Set by <code className="text-foreground">FAMILIAR_VOICE_URL</code>{' '}
              where Familiar runs, so it can&rsquo;t be changed here.
            </span>
          </p>
        )}

        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`${id}-on`}>Microphone and speaker</FieldLabel>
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

        {/* Faded while voice is off, keeping what each service has. */}
        <section
          className={cn(
            'flex flex-col gap-2 transition-opacity',
            !draft.on && 'opacity-50',
          )}
        >
          <h3 id={`${id}-service`} className="text-xs font-medium">
            Service
          </h3>
          <RadioGroup
            aria-labelledby={`${id}-service`}
            value={draft.service}
            onValueChange={(service) =>
              edit({ service: service as VoiceService })
            }
            disabled={fixed || !draft.on}
            className="gap-1.5"
          >
            <ChoiceCard
              value="openrouter"
              title={
                <>
                  OpenRouter
                  {openrouterKey !== undefined && (
                    <Badge
                      variant={openrouterKey ? 'secondary' : 'destructive'}
                    >
                      {openrouterKey ? 'Key set' : 'No key'}
                    </Badge>
                  )}
                </>
              }
              description={
                openrouterKey === false ? (
                  <>
                    xAI&rsquo;s voice. Add an OpenRouter key in {providersLink}{' '}
                    to use it.
                  </>
                ) : (
                  <>
                    xAI&rsquo;s voice, with the OpenRouter key in{' '}
                    {providersLink}.
                  </>
                )
              }
            >
              {testHere('openrouter')}
            </ChoiceCard>
            <ChoiceCard
              value="server"
              title="Your own service"
              description="Anything with OpenAI’s audio API, such as lipservice or Speaches."
            >
              {draft.service === 'server' && (
                <>
                  <ServerFields
                    id={id}
                    url={draft.url}
                    token={draft.token}
                    tokenSaved={hasToken && !draft.removeToken}
                    disabled={fixed || !draft.on}
                    onUrl={(url) => edit({ url })}
                    onToken={(token) => edit({ token, removeToken: false })}
                    onRemoveToken={() => edit({ token: '', removeToken: true })}
                  />
                  {testHere('server')}
                </>
              )}
            </ChoiceCard>
          </RadioGroup>
        </section>

        <FieldError>{save.error?.message}</FieldError>
        <SettingsFooter
          canSave={changed && valid && !fixed && !save.isPending}
          onDiscard={changed ? () => setDraft(draftOf(voice)) : undefined}
        />
      </FieldGroup>
    </form>
  )
}
