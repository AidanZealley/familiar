import { memo, useMemo } from 'react'
import { cn } from 'cn'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { MessageScrollerItem } from '@/components/ui/message-scroller'
import { dayStarts, replyRuns } from './layout'
import { TranscriptItem } from '../transcript-item'
import type { TranscriptItemsProps } from './types'

/** The transcript's items. */
export const TranscriptItems = memo(function TranscriptItems({
  items,
  dm,
  turns,
}: TranscriptItemsProps) {
  const busyFamiliars = useMemo(
    () =>
      new Set<number>(
        turns
          .filter(({ status }) => status !== 'running')
          .map(({ familiar }) => familiar),
      ),
    [turns],
  )
  const runs = useMemo(() => replyRuns(items), [items])
  // Each run by its last item, under which a DM shows the time.
  const ends = useMemo(
    () => new Map([...runs.values()].map((run) => [run.last, run])),
    [runs],
  )
  const days = useMemo(() => dayStarts(items), [items])

  return items.map((item) => (
    <MessageScrollerItem
      key={item.id}
      messageId={item.id}
      // Lay out every message: deferred ones are estimated at 10rem, and the
      // page jumps as each grows to its real height.
      className={cn(
        'flex flex-col gap-5 [content-visibility:visible]',
        // Reduce the transcript's 20px gap to match the 8px within a reply.
        item.type === 'reply' &&
          !item.quiet &&
          !runs.has(item.id) &&
          !days.has(item.id) &&
          '-mt-3',
      )}
    >
      {/* Inside the item, so the scroller's history stays its own. */}
      {days.has(item.id) && (
        <Marker variant="separator">
          <MarkerContent>{days.get(item.id)}</MarkerContent>
        </Marker>
      )}
      <TranscriptItem
        item={item}
        dm={dm}
        busy={item.type === 'reply' && busyFamiliars.has(item.familiar)}
        run={runs.get(item.id)}
        end={ends.get(item.id)}
      />
    </MessageScrollerItem>
  ))
})
