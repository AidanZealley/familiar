import type { ImapFlow, MessageStructureObject } from 'imapflow'
import { compile } from 'html-to-text'

/**
 * The most of an email's text that's downloaded; past it, it's cut short.
 * Deeply nested HTML takes far longer to read as it grows, so this also
 * bounds how long an outsider's email can hold up the process.
 */
const MAX_BYTES = 256 * 1024

const isText = ({ type }: MessageStructureObject) =>
  type === 'text/html' || type === 'text/plain'

/**
 * The parts to read an email from, in order: where it offers the same text
 * several ways the HTML one, as some shops' plain one only says to use
 * another app.
 */
function textParts(node: MessageStructureObject): MessageStructureObject[] {
  // An attached email's own parts are part of that file.
  if (node.disposition === 'attachment' || node.type === 'message/rfc822') {
    return []
  }
  if (!node.childNodes) {
    return isText(node) ? [node] : []
  }
  const children = node.childNodes.map(textParts).filter((c) => c.length)
  if (node.type !== 'multipart/alternative') {
    return children.flat()
  }
  return (
    children.find((parts) => parts.some(({ type }) => type === 'text/html')) ??
    children[0] ??
    []
  )
}

/** The names of an email's files, leaving out pictures its HTML shows. */
export function attachmentNames(node: MessageStructureObject): string[] {
  if (node.childNodes && node.type !== 'message/rfc822') {
    return node.childNodes.flatMap(attachmentNames)
  }
  const name = node.dispositionParameters?.filename ?? node.parameters?.name
  const shown = node.id && node.type.startsWith('image/')
  return node.disposition === 'attachment' ||
    node.type === 'message/rfc822' ||
    (name && !shown)
    ? [name ?? node.type]
    : []
}

/** The text of an email with this structure, and whether it was cut short. */
export async function emailText(
  client: ImapFlow,
  uid: number,
  structure: MessageStructureObject,
) {
  const texts: string[] = []
  let left = MAX_BYTES
  for (const { part, type } of textParts(structure)) {
    if (left <= 0) {
      break
    }
    const { content } = await client.download(String(uid), part ?? '1', {
      uid: true,
      maxBytes: left,
    })
    const chunks: Buffer[] = []
    for await (const chunk of content ?? []) {
      chunks.push(chunk as Buffer)
    }
    const bytes = Buffer.concat(chunks)
    left -= bytes.length
    const text = decode(bytes)
    texts.push(type === 'text/html' ? htmlText(text) : tidy(text))
  }
  return { text: texts.filter(Boolean).join('\n\n'), cut: left <= 0 }
}

/** ImapFlow has decoded what the part names; a part that names nothing, or lies, may not be UTF-8. */
function decode(bytes: Buffer) {
  try {
    // As a stream, so a character cut off at the end isn't an error.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, {
      stream: true,
    })
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const toText = compile({
  wordwrap: false,
  limits: { maxDepth: 200 },
  formatters: {
    // Layout tables put words in neighbouring cells, which would run together.
    cell: (element, walk, builder) => {
      builder.addInline(' ')
      walk(element.children, builder)
      builder.addInline(' ')
    },
  },
  selectors: [
    { selector: 'img', format: 'skip' },
    { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
    {
      selector: 'tr',
      format: 'block',
      options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
    },
    { selector: 'td', format: 'cell' },
    { selector: 'th', format: 'cell' },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
      selector,
      options: { uppercase: false },
    })),
  ],
})

/**
 * `text` without the characters that show nothing, which shops pad previews
 * with. Joiners stay between others, where words and emoji need them. Each
 * pattern here takes time in step with the text: it's an outsider's.
 */
export const visible = (text: string) =>
  text
    .replace(
      /(?!\u200c|\u200d|[\ufe00-\ufe0f])\p{Default_Ignorable_Code_Point}/gu,
      '',
    )
    .replace(/(?:\u200c|\u200d)+/g, (joiners, at: number, whole: string) =>
      /^\S\S$/.test(
        `${whole[at - 1] ?? ' '}${whole[at + joiners.length] ?? ' '}`,
      )
        ? joiners
        : '',
    )

const tidy = (text: string) =>
  visible(text)
    .split(/\r\n?|\n/)
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

const htmlText = (html: string) =>
  tidy(
    visible(toText(html))
      .replace(/[^\S\n]+/g, ' ')
      .replace(/\n /g, '\n'),
  )
