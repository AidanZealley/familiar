import type { Models } from '@earendil-works/pi-ai'
import type { Workspace } from '@familiar-ai/core'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { validator } from 'hono/validator'
import { VoiceSetting, type VoiceSettings } from './voice-setting.ts'

export type VoiceOptions = {
  settings: VoiceSettings
  /** Where the OpenRouter key is saved, with its models'. */
  models?: Pick<Models, 'getAuth'>
  workspace: Pick<Workspace, 'familiars'>
  /** Replaceable in tests. */
  fetch?: typeof fetch
}

const OPENROUTER = {
  base: 'https://openrouter.ai/api/v1/',
  // xAI's, as lipservice uses: quick to start speaking, and keyterms work.
  transcription: 'x-ai/grok-stt-2.0',
  speech: 'x-ai/grok-voice-tts-1.0',
  voice: 'eve',
}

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
        method: 'POST',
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

  /** `text` as MP3, streamed as it's made. */
  const speak = async (target: Target, text: string, signal: AbortSignal) => {
    const response = await call(target, 'audio/speech', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(target.models && {
          model: target.models.speech,
          voice: target.models.voice,
        }),
        input: text,
        response_format: 'mp3',
      }),
      signal,
    })
    if (!response.body) {
      throw new VoiceError(502, `${target.name} sent no audio.`)
    }
    return response.body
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
