import type { LiveState } from '@earendil-works/pi-durable'
import { expect, test } from 'vitest'
import { activityOf, type Chat } from './activity.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { RoomId } from './rooms.ts'

test("a running turn says which of its run's tool rounds the reply so far answers", () => {
  const live = {
    run: { taskId: 1, inputs: [9], turns: 2 },
    generation: { attempt: 0 },
  } as unknown as LiveState
  const chat: Chat = {
    live,
    inbox: null,
    origin: () => ({ room: 7 as RoomId, cause: 5 as never }),
  }
  expect(activityOf(7 as RoomId, [3 as FamiliarId], () => chat)).toEqual({
    3: {
      familiar: 3,
      cause: 5,
      status: 'running',
      round: 2,
      generation: { attempt: 0 },
    },
  })
})
