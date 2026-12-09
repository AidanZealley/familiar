import { infiniteQueryOptions } from '@tanstack/react-query'
import { workspace } from '@/lib/familiar'

/**
 * Every call, newest first, a page at a time. The usage page waits for its
 * first page and the table reads it, from this one cache entry.
 */
export const usageRequestsQuery = infiniteQueryOptions({
  queryKey: ['usage', 'requests'],
  queryFn: ({ pageParam }) => workspace.usage.requests({ before: pageParam }),
  initialPageParam: undefined as number | undefined,
  getNextPageParam: (page) => page.next,
})
