import { cn } from 'cn'
import { useState } from 'react'
import { ReplyText } from '@/components/chat/components/reply-text'
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { plainText } from '@/lib/workspace'
import type { MessageTextProps } from './types'

/** Lists, headings, code, tables, quotes and images, which need the room. */
const BLOCKS = /^\s*([-*+] |\d+[.)] |#{1,6} |```|~~~|\||>)|!\[|\$\$/m

/** What the chat's text is drawn at, which `zoom` grows with all it holds. */
const CHAT_SIZE = 14

/**
 * The chat's colours, as shades of the page's ink on its paper. Code keeps the
 * dark theme's, as its highlighting is made for it. Links only look like
 * links: following one would leave the display.
 */
const ON_PAGE = [
  '[--link:currentColor] [--foreground:currentColor] [--muted-foreground:currentColor]',
  '[--muted:color-mix(in_srgb,currentColor_12%,transparent)] [--sidebar:var(--muted)] [--background:transparent]',
  '[--border:color-mix(in_srgb,currentColor_30%,transparent)]',
  '[&_[data-streamdown=code-block]]:bg-neutral-900 [&_[data-streamdown=code-block]]:text-neutral-100',
  '[&_[data-streamdown=code-block-body]]:border-0 [&_[data-streamdown=code-block-body]]:bg-transparent',
  '[&_[data-streamdown=code-block-actions]]:hidden',
  '[&_[data-streamdown=mermaid-block]]:bg-neutral-900 [&_[data-streamdown=mermaid-block]]:text-neutral-100',
  // A table has its own frame, so it doesn't need the room for another.
  '[&_[data-streamdown=table-wrapper]]:border-0 [&_[data-streamdown=table-wrapper]]:bg-transparent [&_[data-streamdown=table-wrapper]]:p-0',
  '**:data-[streamdown=link]:pointer-events-none',
].join(' ')

/**
 * All it said, as large as that allows. More than fits scrolls: it follows a
 * reply as it's written, until someone scrolls back up, and stays where it is
 * once that's done. A message that was already there starts from its top.
 */
export const MessageText = ({ text, live = false }: MessageTextProps) => {
  const { length } = plainText(text)
  const long = length > 110 || BLOCKS.test(text)
  const size = long ? 26 : length > 60 ? 34 : 44

  // From when it opened, as a reply's last words come once it's no longer live.
  const [follows] = useState(live)

  return (
    <MessageScrollerProvider
      autoScroll={follows}
      defaultScrollPosition={follows ? 'end' : 'start'}
    >
      <MessageScroller className="flex-1">
        <MessageScrollerViewport className="scrollbar-none mask-none! outline-none [-webkit-mask-image:none]!">
          <MessageScrollerContent className="px-8 py-6">
            <MessageScrollerItem
              className={cn(
                '[content-visibility:visible]',
                ON_PAGE,
                !long && 'my-auto',
              )}
              style={{ zoom: size / CHAT_SIZE }}
            >
              <ReplyText
                text={text}
                className={cn(
                  'wrap-break-word',
                  long ? 'leading-[1.4]' : 'leading-[1.15] font-semibold',
                )}
              />
            </MessageScrollerItem>
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>
  )
}
