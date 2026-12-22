import type { JsonObject, LiveSource, ToolRun } from '@familiar-ai/client'
import { useRoomStore } from '@familiar-ai/client/react'
import type { Host, Outcome } from 'gencn'
import { useMemo, useState } from 'react'
import { blocks } from '@/cards/blocks'
import { View } from '@/components/generative/view'
import { RunApproval } from './components/run-approval'
import type { Ask } from './components/run-approval/types'
import type { LiveCardProps } from './types'

/**
 * A card a Familiar showed. It follows its sources while it's on screen, and
 * its controls run the Familiar's tools for the person, with no model. The
 * server checks each read and run, so an old card can do no more than its
 * Familiar can now. What a tap did shows in the card alone, which keeps its
 * height: approval and failure both take the card's status line.
 */
export const LiveCard = ({ spec, familiar, call }: LiveCardProps) => {
  const room = useRoomStore()
  // Taps waiting for a yes or no, oldest first: one is asked at a time.
  const [asks, setAsks] = useState<Ask[]>([])

  const host = useMemo<Host>(() => {
    const approve = (tool: string, args: JsonObject) =>
      new Promise<boolean>((resolve) => {
        const ask: Ask = {
          tool,
          args,
          answer: (approved) => {
            setAsks((asks) => asks.filter((other) => other !== ask))
            resolve(approved)
          },
        }
        setAsks((asks) => [...asks, ask])
      })
    return {
      watch: (source, onUpdate) => ({
        // The daemon checked the spec's sources, and core checks them again.
        stop: room.watch({ familiar, source: source as LiveSource }, onUpdate),
      }),
      run: async (tool, given) => {
        // From a spec and its state, which are JSON.
        const args = given as JsonObject
        const request = { tool, args, from: { card: call } }
        const run = await room.tools.run(familiar, request)
        if (run.outcome !== 'ask') {
          return outcomeOf(run)
        }
        return (await approve(tool, args))
          ? outcomeOf(
              await room.tools.run(familiar, { ...request, approved: true }),
            )
          : { outcome: 'declined' }
      },
    }
  }, [room, familiar, call])

  return (
    <div className="w-full max-w-md">
      <View
        spec={spec}
        blocks={blocks}
        host={host}
        ask={asks[0] && <RunApproval ask={asks[0]} />}
      />
    </div>
  )
}

/** What a run came to, for the card's controls and status line. */
const outcomeOf = (run: ToolRun): Outcome => {
  switch (run.outcome) {
    case 'done':
      return run
    case 'failed':
      return { outcome: 'failed', message: run.message ?? "It didn't work." }
    case 'unavailable':
      return { outcome: 'failed', message: "This isn't available now." }
    case 'running':
      return { outcome: 'failed', message: "It's still running." }
    default:
      return { outcome: 'failed', message: 'It may not have finished.' }
  }
}
