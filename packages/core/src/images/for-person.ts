import type { ImageContent, Message } from '@earendil-works/pi-ai'
import type { ImagesApi } from './index.ts'
import { fromBase64 } from './prepare.ts'
import { IMAGE_LIMITS, type ImageId } from './types.ts'

/** MCP's content annotations, which a tool's result keeps as the server sent them. */
type Annotated = { annotations?: { audience?: unknown } }

/**
 * The images in `messages`' tool results that their tools meant the person
 * to see: those MCP's `audience` annotation names `user` for. Others are
 * only for the model, such as the screenshot after each step on a computer.
 */
export const imagesForPerson = (messages: readonly Message[]) =>
  messages.flatMap((message) =>
    message.role === 'toolResult'
      ? message.content.filter((part): part is ImageContent => {
          const audience = (part as Annotated).annotations?.audience
          return (
            part.type === 'image' &&
            Array.isArray(audience) &&
            audience.includes('user')
          )
        })
      : [],
  )

/**
 * Stores the images in `messages` meant for the person, as many as a message
 * carries, and returns their IDs. One that can't be stored isn't shown: what
 * was said with them matters more.
 */
export async function keepForPerson(
  images: Pick<ImagesApi, 'upload'>,
  messages: readonly Message[],
) {
  const ids = new Set<ImageId>()
  for (const { data } of imagesForPerson(messages)) {
    if (ids.size === IMAGE_LIMITS.count) {
      break
    }
    try {
      ids.add((await images.upload(fromBase64(data))).id)
    } catch {
      // If the workspace closed, posting what was said fails too.
    }
  }
  return [...ids]
}
