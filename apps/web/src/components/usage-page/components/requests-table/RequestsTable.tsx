import { SparkleIcon, StackIcon } from '@phosphor-icons/react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useTable } from '@tanstack/react-table'
import type { UsageRequest } from '@familiar-ai/client'
import { cn } from 'cn'
import { useMemo } from 'react'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { LoadingLabel } from '@/components/loading-label'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { workspace } from '@/lib/familiar'
import { KIND_LABELS } from '@/lib/usage'
import { useFamiliars } from '@/lib/workspace'
import { columns, features } from './columns'
import { RequestFilter } from './components/request-filter'

/**
 * How each column sits. Wide screens fix each column's width, so loading
 * older rows never re-flows the table; a phone folds a row to two lines.
 */
const layout: Record<string, string> = {
  time: 'max-md:hidden md:w-36',
  familiar: 'max-md:truncate md:w-28 md:truncate',
  kind: 'max-md:whitespace-normal md:w-32',
  model: 'max-md:hidden md:truncate',
  input: 'max-md:hidden md:w-16 text-right tabular-nums',
  cached: 'max-md:hidden md:w-16 text-right tabular-nums',
  output: 'max-md:hidden md:w-16 text-right tabular-nums',
  cost: 'md:w-20 text-right tabular-nums',
  detail:
    'md:hidden max-md:col-span-3 max-md:pt-0 text-muted-foreground max-md:whitespace-normal',
}

const none: UsageRequest[] = []

/**
 * Every call, newest first, a page at a time as older ones are asked for.
 * Familiar and kind filter what's loaded; the server has no filter, so a
 * rare kind may need older pages loaded first.
 */
export const RequestsTable = () => {
  const familiars = useFamiliars()
  const requests = useInfiniteQuery({
    queryKey: ['usage', 'requests'],
    queryFn: ({ pageParam }) => workspace.usage.requests({ before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next,
  })
  const data = useMemo(
    () => requests.data?.pages.flatMap((page) => page.requests) ?? none,
    [requests.data],
  )
  const table = useTable({
    features,
    columns,
    data,
    getRowId: (request) => String(request.entry),
  })
  const familiar = table.getColumn('familiar')
  const kind = table.getColumn('kind')
  const rows = table.getRowModel().rows
  const filtered = rows.length !== data.length

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Requests</CardTitle>
        <CardAction className="flex flex-wrap justify-end gap-2">
          <RequestFilter
            label="Familiar"
            icon={SparkleIcon}
            all="All Familiars"
            options={familiars.map(({ id, name }) => ({
              value: String(id),
              label: name,
            }))}
            value={String(familiar?.getFilterValue() ?? 'all')}
            onChange={(value) =>
              familiar?.setFilterValue(
                value === 'all' ? undefined : Number(value),
              )
            }
          />
          <RequestFilter
            label="Kind"
            icon={StackIcon}
            all="All kinds"
            options={Object.entries(KIND_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
            value={String(kind?.getFilterValue() ?? 'all')}
            onChange={(value) =>
              kind?.setFilterValue(value === 'all' ? undefined : value)
            }
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        {requests.isPending ? (
          <LoadingLabel label="Loading requests…" />
        ) : requests.isError ? (
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            Couldn’t load requests.
            <Button
              variant="outline"
              size="sm"
              onClick={() => requests.refetch()}
            >
              Try again
            </Button>
          </div>
        ) : (
          <>
            <Table className="md:table-fixed">
              <TableHeader className="max-md:hidden">
                {table.getHeaderGroups().map((group) => (
                  <TableRow key={group.id}>
                    {group.headers.map((header) => (
                      <TableHead
                        key={header.id}
                        className={cn(layout[header.column.id])}
                      >
                        <table.FlexRender header={header} />
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow
                    key={row.id}
                    className="max-md:grid max-md:grid-cols-[6rem_1fr_auto] max-md:gap-x-3"
                  >
                    {row.getAllCells().map((cell) => (
                      <TableCell
                        key={cell.id}
                        className={cn(layout[cell.column.id])}
                      >
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length === 0 && (
              <p className="py-3 text-sm text-muted-foreground">
                {filtered
                  ? 'None of the loaded requests match.'
                  : 'No requests yet.'}
              </p>
            )}
            <div className="flex justify-center pt-3">
              {requests.hasNextPage ? (
                // Stays in place while loading, so nothing below it moves.
                <Button
                  variant="outline"
                  disabled={requests.isFetchingNextPage}
                  onClick={() => requests.fetchNextPage()}
                >
                  {requests.isFetchingNextPage && <HourglassSpinner />}
                  {requests.isFetchingNextPage
                    ? 'Loading older…'
                    : 'Load older'}
                </Button>
              ) : (
                rows.length > 0 && (
                  <span className="text-sm text-muted-foreground">
                    That’s everything.
                  </span>
                )
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
