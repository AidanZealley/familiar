import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'

/** Where lipservice runs, and this installation's token for it. */
export type VoiceService = {
  url: string
  token: string
  /** Replaceable in tests. */
  fetch?: typeof fetch
}

/** The service set by the environment, or undefined without one. */
export function voiceService(
  env: NodeJS.ProcessEnv = process.env,
): VoiceService | undefined {
  const { FAMILIAR_VOICE_URL: url, FAMILIAR_VOICE_TOKEN: token } = env
  return url && token ? { url, token } : undefined
}

/** A recording's limit is the service's own, 25 MB, with room for its form. */
const MAX_RECORDING = 25 * 1024 * 1024 + 64 * 1024
const MAX_SPEECH = 256 * 1024

/**
 * Speech to text and text to speech, mounted at `/voice`: the browser's
 * requests passed on with the token, which it never sees. Both bodies pass
 * through as they arrive.
 */
export function voiceRoutes({ url, token, ...options }: VoiceService) {
  const request = options.fetch ?? fetch

  const forward = async (c: Context, path: string) => {
    let response: Response
    try {
      response = await request(new URL(path, url), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': c.req.header('content-type') ?? '',
        },
        body: c.req.raw.body,
        duplex: 'half',
        signal: c.req.raw.signal,
      })
    } catch {
      return c.json({ error: "The voice service can't be reached." }, 502)
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        { error?: { message?: string } } | undefined
      // Its refusal of the token is this daemon's to fix, not the browser's.
      const refused = response.status === 401 || response.status === 403
      return c.json(
        {
          error: refused
            ? "The voice service refused Familiar's token."
            : (body?.error?.message ?? 'The voice service failed.'),
        },
        refused || response.status >= 500 ? 502 : 400,
      )
    }
    return new Response(response.body, {
      headers: { 'content-type': response.headers.get('content-type') ?? '' },
    })
  }

  const limit = (maxSize: number, error: string) =>
    bodyLimit({ maxSize, onError: (c) => c.json({ error }, 413) })

  return new Hono()
    .get('/', (c) => c.json({ available: true }))
    .post(
      '/transcriptions',
      limit(MAX_RECORDING, 'That recording is too long.'),
      (c) => forward(c, '/v1/audio/transcriptions'),
    )
    .post('/speech', limit(MAX_SPEECH, 'That text is too long.'), (c) =>
      forward(c, '/v1/audio/speech'),
    )
}
