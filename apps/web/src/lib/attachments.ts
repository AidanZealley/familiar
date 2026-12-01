import {
  FILE_LIMITS,
  IMAGE_LIMITS,
  type FileErrorCode,
  type ImageErrorCode,
  type UploadError,
} from '@familiar-ai/client'
import { formatBytes } from './format'

const encode = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))),
      type,
      0.85,
    ),
  )

/**
 * `file` as it's best uploaded: as it is when it's a GIF or already no
 * larger than the daemon keeps, else drawn upright at that size and encoded
 * once, as PNG if it was one and JPEG otherwise, so a phone photo sends
 * hundreds of kilobytes, not megabytes. The daemon prepares what's stored,
 * so anything the browser can't decode goes as it is, for the daemon to
 * decide.
 */
export async function shrinkForUpload(file: File): Promise<Blob> {
  if (file.type === 'image/gif') {
    return file
  }
  const bitmap = await createImageBitmap(file).catch(() => undefined)
  if (!bitmap) {
    return file
  }
  try {
    const scale = IMAGE_LIMITS.pixels / Math.max(bitmap.width, bitmap.height)
    if (scale >= 1) {
      return file
    }
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')!
    // JPEG has no transparency: what's clear shows white, not black.
    if (type === 'image/jpeg') {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await encode(canvas, type).catch(() => file)
  } finally {
    bitmap.close()
  }
}

/**
 * Whether `file` goes as an image, by the type the browser gives it. SVGs
 * and formats of one program's own, such as a CAD drawing, go as files.
 */
export const isImage = (file: File) => /^image\/(?!svg|vnd\.)/.test(file.type)

/** Why the daemon refused an upload, in the composer's words. */
export const refusalOf = (
  file: File,
  code: NonNullable<UploadError['code']>,
) =>
  isImage(file)
    ? imageRefusals[code as ImageErrorCode]
    : fileRefusals[code as FileErrorCode]

const imageRefusals: Record<ImageErrorCode, string> = {
  unsupported: "That image's format isn't supported: try a PNG, JPEG or WebP.",
  'too-large': 'That image is too large.',
  unreadable: "That image couldn't be read.",
  missing: 'That image is no longer stored. Attach it again.',
  unavailable: "This Familiar can't take images.",
}

const fileRefusals: Record<FileErrorCode, string> = {
  'too-large': `A file may be up to ${formatBytes(FILE_LIMITS.bytes)}.`,
  full: "There's no room for more files. Sent files are removed after a while.",
  missing: 'That file is no longer kept. Attach it again.',
  unavailable: "This Familiar can't take files.",
}
