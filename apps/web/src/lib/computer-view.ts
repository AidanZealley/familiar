import type { ComputerPart } from '@familiar-ai/computer'
import { useMatch, useNavigate, useRouter } from '@tanstack/react-router'
import { useMemo } from 'react'

/**
 * How the DM shows its Familiar's computer beside the chat: popped out over
 * it, or full screen with the chat docked. The popover's own preview isn't
 * one: it's the popover's.
 */
export type ComputerView = 'pop' | 'full'

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** This entry was pushed by going full screen, so leaving goes back. */
    computerFull?: true
  }
}

/** The part shown first: where a Familiar mostly works. */
export const defaultPart: ComputerPart = 'browser'

/**
 * The DM route's `validateSearch`: its view of the computer, if any, and
 * which part's screen its views show.
 */
export const computerViewSearch = (
  search: Record<string, unknown>,
): { computer?: ComputerView; part?: ComputerPart } => ({
  computer:
    search.computer === 'pop' || search.computer === 'full'
      ? search.computer
      : undefined,
  part: search.part === 'desktop' ? 'desktop' : undefined,
})

/**
 * The DM's view of its Familiar's computer, which lives in the URL's search
 * (`?computer=full`), as dialogs do: only a DM's, so the parameter means
 * nothing anywhere else. Going full screen pushes a history
 * entry, so a phone's Back leaves it; every other change replaces the URL.
 * Which part's screen it shows, the person's choice, is there too, so each
 * view of it shows the same one.
 */
export const useComputerView = () => {
  const router = useRouter()
  const navigate = useNavigate()
  const { computer: view, part = defaultPart } =
    useMatch({
      from: '/dm/$familiar',
      shouldThrow: false,
      select: (match) => match.search,
    }) ?? {}

  const show = useMemo(() => {
    const go = (next: ComputerView | undefined) =>
      navigate({
        to: '.',
        search: (prev) => ({ ...prev, computer: next }),
        ...(next === 'full'
          ? { state: { computerFull: true as const } }
          : { replace: true, state: (prev) => prev }),
      })
    return (next: ComputerView | undefined) => {
      if (!router.state.location.state.computerFull || next === 'full') {
        return void go(next)
      }
      // Back over the entry going full screen pushed, then on to `next`.
      const stop = router.history.subscribe(() => {
        stop()
        void go(next)
      })
      router.history.back()
    }
  }, [router, navigate])
  const showPart = (next: ComputerPart) =>
    void navigate({
      to: '.',
      search: (prev) => ({
        ...prev,
        part: next === defaultPart ? undefined : next,
      }),
      replace: true,
      state: (prev) => prev,
    })
  return { view, part, show, showPart }
}
