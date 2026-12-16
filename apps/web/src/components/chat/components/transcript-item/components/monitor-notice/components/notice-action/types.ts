import type { NoticeData, NoticeRuns } from '@familiar-ai/client'

export type NoticeActionProps = {
  familiar: number
  action: NoticeData['actions'][number]
  /** The notice's entry and the action's index in it. */
  from: { notice: number; action: number }
  variant: 'default' | 'outline'
  /** How it came out, from the room's log. */
  run: NoticeRuns[number]
}
