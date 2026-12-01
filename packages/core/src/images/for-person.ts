import type { ImageContent, Message } from '@earendil-works/pi-ai'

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
