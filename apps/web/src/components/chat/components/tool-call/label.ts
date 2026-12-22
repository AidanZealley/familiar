import type { ToolCall } from '@familiar-ai/client'
import { CARD_GUIDE, SHOW_CARD } from '@/cards/catalog'

type Status = ToolCall['status']

/** `search_notes` or `home-assistant` as words: `search notes`, `home assistant`. */
const words = (name: string) => name.replace(/[_-]+/g, ' ').trim()

/**
 * A tool's name as a person reads it. Core names an MCP server's tools
 * `mcp__<server>__<tool>`, and a server's title is its name, so this shows
 * the server and the tool: `Notes · search notes`.
 */
export const toolName = (name: string) => {
  const mcp = /^mcp__([a-z][a-z0-9-]*)__(.+)$/.exec(name)
  if (!mcp) {
    return name
  }
  const server = words(mcp[1])
  return `${server.charAt(0).toUpperCase()}${server.slice(1)} · ${words(mcp[2])}`
}

/**
 * How a tool call's row reads at each status. `codemode` runs a script that
 * calls tools, which show under it. `tool_search`, in older chats, is how a
 * Familiar found an MCP server's tools, so it reads as that step.
 */
export const toolLabel = (name: string, status: Status) => {
  if (name === 'codemode') {
    return {
      running: 'Running a script…',
      done: 'Ran a script',
      error: 'Script failed',
    }[status]
  }
  if (name === 'tool_search') {
    return {
      running: 'Looking for tools…',
      done: 'Looked for tools',
      error: "Couldn't look for tools",
    }[status]
  }
  if (name === 'forward_message') {
    return {
      running: 'Passing your message on…',
      done: 'Passed your message on',
      error: "Couldn't pass your message on",
    }[status]
  }
  if (name === SHOW_CARD) {
    return {
      running: 'Making a card…',
      done: 'Made a card',
      error: 'Card needed fixing',
    }[status]
  }
  if (name === CARD_GUIDE) {
    return {
      running: 'Looking at what a card can show…',
      done: 'Looked at what a card can show',
      error: "Couldn't look at what a card can show",
    }[status]
  }
  const shown = toolName(name)
  return {
    running: `Running ${shown}…`,
    done: `Used ${shown}`,
    error: `${shown} failed`,
  }[status]
}
