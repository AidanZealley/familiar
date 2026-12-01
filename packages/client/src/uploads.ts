import type {
  FILE_LIMITS as CoreFileLimits,
  FileErrorCode,
  IMAGE_LIMITS as CoreImageLimits,
  ImageErrorCode,
} from '@familiar-ai/core/http'

/**
 * What an image may be, as core takes it: typed against it, so a change
 * there is a type error here, without loading its runtime. The server
 * prepares each upload to fit; a client may shrink one first, to send less.
 */
export const IMAGE_LIMITS: typeof CoreImageLimits = {
  count: 10,
  bytes: 1_500_000,
  pixels: 1568,
  upload: 20 * 1024 * 1024,
}

/** What a message's files may be, as core takes them, typed as above. */
export const FILE_LIMITS: typeof CoreFileLimits = {
  count: 10,
  bytes: 256 * 1024 * 1024,
}

/**
 * An upload that failed. `code` says why the server refused it, for the
 * host to word; without one, it didn't reach the server or its answer was
 * lost, and trying again may work.
 */
export class UploadError extends Error {
  readonly code: ImageErrorCode | FileErrorCode | undefined
  constructor(message: string, code?: ImageErrorCode | FileErrorCode) {
    super(message)
    this.code = code
  }
}

export type UploadOptions = {
  /** Bytes sent so far, of `total`. Only without a custom `fetch`. */
  onProgress?: (loaded: number, total: number) => void
  signal?: AbortSignal
}

/** What was stored, as a response answers, or an UploadError. */
const answer = <Ref>(status: number, body: unknown): Ref => {
  if (status === 201) {
    return body as Ref
  }
  const { error, code } = (body ?? {}) as { error?: unknown; code?: unknown }
  throw new UploadError(
    typeof error === 'string' ? error : `Upload failed: ${status}`,
    typeof code === 'string' ? (code as UploadError['code']) : undefined,
  )
}

const unreached = () => new UploadError('Upload failed: no response')

/**
 * Posts `blob` to `url` as an upload. Through `fetch` when the host
 * gave one, so it sees every request; otherwise through XMLHttpRequest,
 * which reports progress as the bytes go.
 */
export async function upload<Ref>(
  url: string,
  blob: Blob,
  fetch: typeof globalThis.fetch | undefined,
  { onProgress, signal }: UploadOptions = {},
): Promise<Ref> {
  if (fetch || typeof XMLHttpRequest === 'undefined') {
    const response = await (fetch ?? globalThis.fetch)(url, {
      method: 'POST',
      body: blob,
      signal,
    }).catch((error: unknown) => {
      throw signal?.aborted ? error : unreached()
    })
    return answer(response.status, await response.json().catch(() => undefined))
  }
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', url)
    request.responseType = 'json'
    request.upload.onprogress = (event) =>
      onProgress?.(event.loaded, event.total)
    request.onload = () => {
      try {
        resolve(answer(request.status, request.response))
      } catch (error) {
        reject(error)
      }
    }
    request.onerror = () => reject(unreached())
    request.onabort = () => reject(signal?.reason)
    signal?.addEventListener('abort', () => request.abort(), { once: true })
    request.send(blob)
  })
}
