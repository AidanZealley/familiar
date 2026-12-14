import type { ImageContent, TextContent } from '@earendil-works/pi-ai'
import {
  AgentDoc,
  defineExtension,
  hook,
  ToolTask,
} from '@earendil-works/pi-durable'
import { fitImage } from '@earendil-works/pi-durable/images/fit'
import {
  imageLimits,
  type ImageProcessor,
} from '@earendil-works/pi-durable/tools'
import type { ImagesOptions } from './index.ts'
import { checkPixels, DEFAULT_MAX_PIXELS, fromBase64 } from './prepare.ts'

/**
 * Characters of base64 one tool result's images may take together. A result
 * is stored as one record, and Cloudflare stores none over 8 MB.
 */
export const RESULT_IMAGE_BYTES = 6_000_000

/**
 * Bounds the images of every tool result before it's stored: each is shrunk
 * to the model's limits, and one that's damaged, or takes the result past
 * `RESULT_IMAGE_BYTES`, is left out with a note. Pi's own `fit-images`
 * extension drops the annotations that say an image is for the person, and
 * doesn't bound a result as a whole. Only the bound applies without
 * `options`, as nothing can be shrunk, and to a script's calls, whose results
 * the model doesn't see.
 */
export const boundToolImages = (options: ImagesOptions | undefined) =>
  defineExtension({
    name: 'familiar.tool-images',
    hooks: [
      hook(ToolTask, {
        afterTool: async (call, result, api, context) => {
          if (!result.output?.some((part) => part.type === 'image')) {
            return undefined
          }
          const processor =
            options && !call.parent ? checked(options) : undefined
          const agent = await api.snapshot(
            AgentDoc,
            api.conversationId,
            context,
          )
          const limits = imageLimits(
            agent?.model &&
              api.models.getModel(agent.model.provider, agent.model.modelId),
          )

          const output: (TextContent | ImageContent)[] = []
          const notes: string[] = []
          let left = RESULT_IMAGE_BYTES
          for (const part of result.output) {
            if (part.type !== 'image') {
              output.push(part)
              continue
            }
            let image = part
            if (processor) {
              const fitted = await fitImage(
                decoded(part.data),
                part.mimeType,
                limits,
                processor,
              )
              if (fitted.kind === 'omitted') {
                notes.push(fitted.note)
                continue
              }
              // Over the part, to keep its annotations.
              image = { ...part, ...fitted.image }
              notes.push(...fitted.notes)
            }
            if (image.data.length > left) {
              notes.push(
                'An image was left out: this result has more than fits. Ask for fewer or smaller images at a time.',
              )
              continue
            }
            left -= image.data.length
            output.push(image)
          }
          return {
            ...result,
            output,
            ...(notes.length && {
              diagnostics: [
                ...(result.diagnostics ?? []),
                {
                  severity: 'info' as const,
                  code: 'image',
                  message: notes.join(' '),
                },
              ],
            }),
          }
        },
      }),
    ],
  })

/** `options`' processor, refusing too many pixels before it decodes them. */
const checked = ({
  processor,
  maxPixels = DEFAULT_MAX_PIXELS,
}: ImagesOptions): ImageProcessor => ({
  prepare: async (bytes, mimeType, limits) => {
    checkPixels(bytes, maxPixels)
    return processor.prepare(bytes, mimeType, limits)
  },
})

/** The bytes of `data`; none, which no processor reads, if it isn't base64. */
const decoded = (data: string) => {
  try {
    return fromBase64(data)
  } catch {
    return new Uint8Array()
  }
}
