import type { Models } from '@earendil-works/pi-ai'
import type { Workspace } from '@familiar-ai/core'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { FamiliarVoices } from './familiar-voices.ts'
import { VoiceSetting, type VoiceSettings } from './voice-setting.ts'

export type VoiceOptions = {
  settings: VoiceSettings
  voices: FamiliarVoices
  /** Where the OpenRouter key is saved, with its models'. */
  models?: Pick<Models, 'getAuth'>
  workspace: Pick<Workspace, 'familiars'>
  /** Replaceable in tests. */
  fetch?: typeof fetch
}

const OPENROUTER = {
  base: 'https://openrouter.ai/api/v1/',
  // xAI's: quick to start speaking, and keyterms work.
  transcription: 'x-ai/grok-stt-2.0',
  speech: 'x-ai/grok-voice-tts-1.0',
  voice: 'eve',
}

/**
 * The audio speech can come as, by its content type: MP3, or raw samples
 * as the OpenAI audio API sends them, 24 kHz signed 16-bit little-endian
 * mono, for players that need no decoding, such as voice satellites.
 */
const SPEECH_FORMATS = {
  mp3: 'audio/mpeg',
  pcm: 'audio/pcm;rate=24000',
} as const
type SpeechFormat = keyof typeof SPEECH_FORMATS

/** xAI's voices, which OpenRouter offers no list of. */
const XAI_VOICES =
  'altair ara atlas aurora carina castor celeste cosmo eve helios helix iris kepler leo liora lumen luna lux naksh orion perseus rex rigel sal sirius ursa zagan zenith'
    .split(' ')
    .map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }))

/** A voice a service offers. */
export type Voice = { id: string; name: string }

/**
 * A service's `GET /audio/voices`: optional in the contract, so one without
 * it offers no voices to choose from.
 */
const ServiceVoices = z.array(
  z.object({ id: z.string().min(1), name: z.string().optional() }),
)

/** The longest text spoken at once: what services such as xAI's take. */
const MAX_SPEECH = 15_000
/** The longest voice ID kept. */
const MAX_VOICE = 200

/** A recording's limit is the services' own, 25 MB, with room for its form. */
const MAX_RECORDING = 25 * 1024 * 1024 + 64 * 1024
/** How many names a transcription may favour: xAI's limit. */
const MAX_KEYTERMS = 100

/** Where speech goes, with what it needs to get there. */
type Target = {
  name: string
  base: URL
  headers: Record<string, string>
  models?: typeof OPENROUTER
}

/** A refusal, by the status the browser gets. */
class VoiceError extends Error {
  readonly status: 400 | 409 | 429 | 502

  constructor(status: VoiceError['status'], message: string) {
    super(message)
    this.status = status
  }
}

/**
 * Speech to text and text to speech, mounted at `/voice`. Requests go to
 * OpenRouter or the owner's own service, with keys and tokens the browser
 * never sees. Nothing is kept: each request reads the setting once and
 * passes audio through as it arrives.
 */
export function voiceRoutes({
  settings,
  voices,
  models,
  workspace,
  ...options
}: VoiceOptions) {
  const request = options.fetch ?? fetch

  const targetOf = async (
    setting = settings.get().setting,
  ): Promise<Target> => {
    if (!setting.on) {
      throw new VoiceError(409, 'Voice is off.')
    }
    switch (setting.service) {
      case 'openrouter': {
        const key = (await models?.getAuth('openrouter'))?.auth.apiKey
        if (!key) {
          throw new VoiceError(409, 'Add an OpenRouter key in Providers.')
        }
        return {
          name: 'OpenRouter',
          base: new URL(OPENROUTER.base),
          headers: { authorization: `Bearer ${key}` },
          models: OPENROUTER,
        } satisfies Target
      }
      case 'server': {
        const { url, token } = setting.server
        if (!url) {
          throw new VoiceError(409, "Add your service's address.")
        }
        // OpenAI's API is under `/v1`, so a bare address means there.
        const base = new URL(url)
        if (base.pathname === '/') {
          base.pathname = '/v1/'
        } else if (!base.pathname.endsWith('/')) {
          base.pathname += '/'
        }
        return {
          name: 'The voice service',
          base,
          headers: token
            ? { authorization: `Bearer ${token}` }
            : ({} as Record<string, string>),
        } satisfies Target
      }
    }
  }

  const call = async (
    target: Target,
    path: string,
    init: RequestInit,
  ): Promise<Response> => {
    let response: Response
    try {
      response = await request(new URL(path, target.base), {
        ...init,
        method: init.method ?? 'POST',
        headers: { ...target.headers, ...init.headers },
      })
    } catch (error) {
      if (init.signal?.aborted) {
        throw error
      }
      throw new VoiceError(502, `${target.name} can't be reached.`)
    }
    if (response.ok) {
      return response
    }
    const body = (await response.json().catch(() => undefined)) as
      { error?: { message?: string } } | undefined
    const message = body?.error?.message
    switch (response.status) {
      // Its refusal of Familiar's key or token is the owner's to fix here.
      case 401:
      case 403:
        throw new VoiceError(
          502,
          `${target.name} refused Familiar's ${target.models ? 'key' : 'token'}.`,
        )
      case 429:
        throw new VoiceError(429, message ?? `${target.name} is busy.`)
    }
    throw new VoiceError(
      response.status < 500 ? 400 : 502,
      message ?? `${target.name} failed (${response.status}).`,
    )
  }

  /** The words in `audio`, favouring the Familiars' names. */
  const transcribe = async (
    target: Target,
    audio: File,
    signal: AbortSignal,
  ) => {
    const body = new FormData()
    body.set('file', audio, audio.name || 'recording')
    if (target.models) {
      body.set('model', target.models.transcription)
    }
    for (const name of await keyterms()) {
      body.append('keyterms', name)
    }
    const response = await call(target, 'audio/transcriptions', {
      body,
      signal,
    })
    const { text } = (await response.json()) as { text?: unknown }
    if (typeof text !== 'string') {
      throw new VoiceError(502, `${target.name} sent no words.`)
    }
    return text.trim()
  }

  const keyterms = async () =>
    [
      ...new Set(
        (await workspace.familiars.list())
          .map(({ name }) => name.trim().slice(0, 100))
          .filter(Boolean),
      ),
    ].slice(0, MAX_KEYTERMS)

  /**
   * `text` as `format`, streamed as it's made, in `voice` or else the
   * service's default.
   */
  const speak = async (
    target: Target,
    text: string,
    signal: AbortSignal,
    voice?: string,
    format: SpeechFormat = 'mp3',
  ) => {
    const response = await call(target, 'audio/speech', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(target.models && {
          model: target.models.speech,
          voice: target.models.voice,
        }),
        ...(voice && { voice }),
        input: text,
        response_format: format,
      }),
      signal,
    })
    if (!response.body) {
      throw new VoiceError(502, `${target.name} sent no audio.`)
    }
    return response.body
  }

  /** The voices the service offers, or none where it can't list them. */
  const voiceList = async (
    target: Target,
    signal: AbortSignal,
  ): Promise<Voice[]> => {
    if (target.models) {
      return XAI_VOICES
    }
    let response: Response
    try {
      response = await call(target, 'audio/voices', { method: 'GET', signal })
    } catch (error) {
      if (error instanceof VoiceError && error.status === 400) {
        return []
      }
      throw error
    }
    const listed = ServiceVoices.safeParse(
      await response.json().catch(() => {}),
    )
    if (!listed.success) {
      throw new VoiceError(502, `${target.name} sent an unreadable voice list.`)
    }
    return listed.data.map(({ id, name }) => ({ id, name: name ?? id }))
  }

  /** The Familiar `id` names, as a number, if there's one. */
  const familiarOf = async (id: unknown) => {
    const familiar = Number(id)
    return (await workspace.familiars.list()).some((f) => f.id === familiar)
      ? familiar
      : undefined
  }

  /** What the settings page shows: never the token itself. */
  const state = async () => {
    const { setting, fixed } = settings.get()
    let problem: string | undefined
    try {
      await targetOf(setting)
    } catch (error) {
      problem = (error as Error).message
    }
    return {
      setting: {
        on: setting.on,
        service: setting.service,
        server: {
          ...(setting.server.url && { url: setting.server.url }),
          hasToken: !!setting.server.token,
        },
      },
      fixed,
      ready: problem === undefined,
      ...(problem !== undefined && { problem }),
    }
  }

  return (
    new Hono()
      .get('/', async (c) => c.json(await state()))
      .put(
        '/',
        validator('json', (body, c) => {
          // Each service's details are kept while it isn't chosen. A token
          // left out is kept too; `null` removes it, as an empty address does.
          const change = (body ?? {}) as {
            server?: { url?: unknown; token?: unknown }
          }
          const previous = settings.get().setting.server
          const { url, token = previous.token } = change.server ?? previous
          const parsed = VoiceSetting.safeParse({
            ...change,
            server: {
              ...(url !== '' && url != null && { url }),
              ...(token != null && { token }),
            },
          })
          if (!parsed.success) {
            const [issue] = parsed.error.issues
            return c.json(
              {
                error: `${issue!.path.join('.') || 'setting'} ${issue!.message}`,
              },
              400,
            )
          }
          return parsed.data
        }),
        async (c) => {
          if (settings.get().fixed) {
            return c.json({ error: 'The environment sets voice.' }, 409)
          }
          settings.set(c.req.valid('json'))
          return c.json(await state())
        },
      )
      .get('/voices', async (c) =>
        c.json(await voiceList(await targetOf(), c.req.raw.signal)),
      )
      .get('/familiars', (c) => c.json(voices.all()))
      .put(
        '/familiars/:id',
        validator('json', (body, c) => {
          const { voice } = (body ?? {}) as { voice?: unknown }
          if (
            voice !== null &&
            (typeof voice !== 'string' ||
              !voice.trim() ||
              voice.length > MAX_VOICE)
          ) {
            return c.json(
              { error: `voice must be a voice's ID, or null for the default` },
              400,
            )
          }
          return { voice: voice?.trim() ?? null }
        }),
        async (c) => {
          const familiar = await familiarOf(c.req.param('id'))
          if (familiar === undefined) {
            return c.json({ error: 'No such Familiar.' }, 404)
          }
          const { voice } = c.req.valid('json')
          voices.set(familiar, voice)
          return c.json({ voice })
        },
      )
      // Speaks as a Familiar, in its voice, or in a voice to try it.
      .post(
        '/speech',
        validator('json', (body, c) => {
          const { text, familiar, voice, format } = (body ?? {}) as Record<
            string,
            unknown
          >
          if (
            typeof text !== 'string' ||
            !text.trim() ||
            text.length > MAX_SPEECH
          ) {
            return c.json(
              { error: `text must be at most ${MAX_SPEECH} characters` },
              400,
            )
          }
          if (familiar !== undefined && voice !== undefined) {
            return c.json(
              { error: 'Send a familiar or a voice, not both.' },
              400,
            )
          }
          if (familiar !== undefined && !Number.isSafeInteger(familiar)) {
            return c.json({ error: 'familiar must be a Familiar’s ID' }, 400)
          }
          if (
            voice !== undefined &&
            (typeof voice !== 'string' || !voice || voice.length > MAX_VOICE)
          ) {
            return c.json({ error: `voice must be a voice's ID` }, 400)
          }
          if (
            format !== undefined &&
            (typeof format !== 'string' ||
              !Object.hasOwn(SPEECH_FORMATS, format))
          ) {
            return c.json({ error: 'format must be mp3 or pcm' }, 400)
          }
          return {
            text,
            familiar: familiar as number | undefined,
            voice: voice as string | undefined,
            format: (format ?? 'mp3') as SpeechFormat,
          }
        }),
        async (c) => {
          const { text, familiar, voice, format } = c.req.valid('json')
          const target = await targetOf()
          const audio = await speak(
            target,
            text,
            c.req.raw.signal,
            voice ??
              (familiar === undefined ? undefined : voices.get(familiar)),
            format,
          )
          return new Response(audio, {
            headers: { 'content-type': SPEECH_FORMATS[format] },
          })
        },
      )
      // Says something, then hears it: both directions, end to end.
      .post('/test', async (c) => {
        const target = await targetOf()
        const { signal } = c.req.raw
        const spoken = await new Response(
          await speak(target, 'This is a voice test.', signal),
        ).arrayBuffer()
        const heard = await transcribe(
          target,
          new File([new Uint8Array(spoken)], 'test.mp3', {
            type: 'audio/mpeg',
          }),
          signal,
        )
        return c.json({ heard })
      })
      .post(
        '/transcriptions',
        bodyLimit({
          maxSize: MAX_RECORDING,
          onError: (c) => c.json({ error: 'That recording is too long.' }, 413),
        }),
        async (c) => {
          const target = await targetOf()
          const file = (await c.req.formData().catch(() => undefined))?.get(
            'file',
          )
          if (!(file instanceof File) || file.size === 0) {
            throw new VoiceError(400, 'Send the recording as `file`.')
          }
          return c.json({
            text: await transcribe(target, file, c.req.raw.signal),
          })
        },
      )
      .onError((error, c) => {
        if (error instanceof VoiceError) {
          return c.json({ error: error.message }, error.status)
        }
        throw error
      })
  )
}
