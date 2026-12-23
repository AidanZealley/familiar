import type { TransportDetailsProps } from './types'

/** How a server is reached. */
export const TransportDetails = ({ transport }: TransportDetailsProps) => (
  <div className="flex flex-col gap-3">
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      {transport.type === 'http' ? (
        <>
          <dt className="text-muted-foreground">URL</dt>
          <dd className="font-mono break-all">{transport.url}</dd>
          <dt className="text-muted-foreground">Sign-in</dt>
          <dd>{transport.auth.type === 'bearer' ? 'Bearer token' : 'None'}</dd>
        </>
      ) : (
        <>
          <dt className="text-muted-foreground">Command</dt>
          <dd className="font-mono break-all">{transport.command}</dd>
          <dt className="text-muted-foreground">Arguments</dt>
          <dd>
            {transport.args.length ? (
              <ol className="flex flex-col gap-1 font-mono break-all">
                {transport.args.map((arg, index) => (
                  <li key={index}>{arg}</li>
                ))}
              </ol>
            ) : (
              'None'
            )}
          </dd>
        </>
      )}
    </dl>
    {transport.type === 'stdio' && (
      <p className="text-xs text-muted-foreground">
        Runs on this machine as the Familiar service's user.
      </p>
    )}
  </div>
)
