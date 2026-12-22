import type { FileRef } from './types.ts'

/**
 * A stored file as a response that only ever downloads. Its name and bytes
 * may come from a Familiar's computer, so nothing is guessed from either:
 * shown as a page, it would run as part of the host's own site.
 */
export const download = ({
  name,
  size,
  bytes,
}: FileRef & { bytes: AsyncIterable<Uint8Array> }) =>
  new Response(streamOf(bytes), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition': attachmentNamed(name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, no-store',
    },
  })

/**
 * RFC 6266's header for `name`, without what could disguise it or leave the
 * folder it's saved in: control and direction characters, and slashes. The
 * plain `filename` is for clients that can't read the encoded one.
 */
export function attachmentNamed(name: string) {
  const plain =
    name.replace(/\p{C}/gu, '').replace(/[\\/]/g, '_').trim() || 'file'
  const ascii = plain.replace(/[^\x20-\x7e]|["%]/g, '_')
  const encoded = encodeURIComponent(plain).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** `bytes` as they're asked for: nothing is read for a HEAD, or once cancelled. */
function streamOf(bytes: AsyncIterable<Uint8Array>) {
  let reading: AsyncIterator<Uint8Array> | undefined
  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull: async (controller) => {
        reading ??= bytes[Symbol.asyncIterator]()
        const { done, value } = await reading.next()
        if (done) {
          controller.close()
        } else {
          controller.enqueue(value as Uint8Array<ArrayBuffer>)
        }
      },
      cancel: async () => {
        await reading?.return?.()
      },
    },
    { highWaterMark: 0 },
  )
}
