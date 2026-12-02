import type { Nodes, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { toString } from 'mdast-util-to-string'
import { gfm } from 'micromark-extension-gfm'

/**
 * A reply as it's read aloud: its words, without the marks around them.
 * Code blocks and tables make no sense by ear, so they're only named.
 */
export function speakable(markdown: string) {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  })
  return blocks(tree.children)
    .join('\n\n')
    .replace(/@\[([^[\]\r\n]+)\]/g, '$1')
}

const blocks = (nodes: readonly RootContent[]): string[] =>
  nodes.flatMap((node) => {
    switch (node.type) {
      case 'code':
        return ['Code block.']
      case 'table':
        return ['Table.']
      case 'list':
      case 'listItem':
      case 'blockquote':
      case 'footnoteDefinition':
        return blocks(node.children)
      case 'html':
      case 'definition':
      case 'thematicBreak':
        return []
      default: {
        const text = words(node).replace(/\s+/g, ' ').trim()
        // A heading or a list's item has no stop of its own to pause at.
        return text ? [/[\p{L}\p{N}]$/u.test(text) ? `${text}.` : text] : []
      }
    }
  })

const words = (node: Nodes): string => {
  switch (node.type) {
    case 'html':
    case 'footnoteReference':
      return ''
    case 'break':
      return ' '
    case 'link': {
      const text = node.children.map(words).join('')
      // An address written out is only worth its site.
      return /^https?:\/\//.test(text) && URL.canParse(text)
        ? new URL(text).host.replace(/^www\./, '')
        : text
    }
    default:
      return 'children' in node
        ? node.children.map(words).join('')
        : toString(node)
  }
}
