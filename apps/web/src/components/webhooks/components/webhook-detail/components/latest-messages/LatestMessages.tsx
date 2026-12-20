import { useQuery } from '@tanstack/react-query'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { formatAgo } from '@/lib/format'
import { messagesQuery } from '../../../../query'
import type { LatestMessagesProps } from './types'

/** The last message, or the last about each thing for an app that says which. */
export const LatestMessages = ({ webhook }: LatestMessagesProps) => {
  const { data: messages, error } = useQuery(messagesQuery(webhook))

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="flex justify-between font-medium">
        {messages && messages.length > 1 ? 'Last messages' : 'Last message'}
        {messages && messages.length > 1 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {messages.length}
          </span>
        )}
      </h3>
      {messages ? (
        messages.length ? (
          <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
            {messages.map(({ subject, value, at }) => (
              <li key={subject ?? ''} className="flex min-w-0 flex-col gap-1">
                <p className="flex justify-between gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate font-mono">{subject}</span>
                  <span className="shrink-0">{formatAgo(at)}</span>
                </p>
                <pre className="bg-muted px-3 py-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                  {JSON.stringify(value, null, 2)}
                </pre>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            None yet. It shows here as soon as the app sends one.
          </p>
        )
      ) : error ? (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      ) : (
        <span
          role="status"
          className="flex items-center gap-2 text-muted-foreground"
        >
          <HourglassSpinner />
          Loading messages…
        </span>
      )}
    </section>
  )
}
