import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { scriptedModels } from '@familiar-ai/core/models/scripted'
import { expect, test } from 'vitest'
import { createMeter, type EvalAccess } from '../memory-eval/model.ts'
import { openHomeWorkspace, score } from './replay.ts'
import { runScenario } from './run.ts'
import { scenarios } from './scenarios.ts'

const scenario = (id: string) => scenarios.find((s) => s.id === id)!
const choice = {
  model: { provider: 'faux', modelId: 'faux-1' },
  thinkingLevel: 'low' as const,
}

test('a hand-written monitor is replayed and scored, right or wrong', async () => {
  const door = scenario('back-door')
  const play = async (entity: string, seconds: number) => {
    const opened = await openHomeWorkspace(door, {
      models: scriptedModels(() => fauxAssistantMessage('OK.')),
      chatModel: choice.model,
    })
    try {
      await opened.watch(entity, 'on', { seconds })
      const fired = await opened.replay()
      return score(door, await opened.familiar.monitors.list(), fired)
    } finally {
      await opened.workspace.dismiss()
    }
  }

  expect(await play('binary_sensor.back_door', 300)).toMatchObject({
    passed: true,
    fired: [25],
  })
  // With no duration, every opening fires.
  expect(await play('binary_sensor.back_door', 0)).toMatchObject({
    passed: false,
    fired: [2, 20],
  })
  expect(await play('binary_sensor.front_door', 300)).toMatchObject({
    passed: false,
    rightEntity: false,
    fired: [11],
  })
})

test('a scenario runs from the conversation to the score', async () => {
  const models = () =>
    scriptedModels((request) =>
      request.type === 'message'
        ? fauxAssistantMessage(
            [
              // Monitor tools are called from code, which finds the room
              // through the script's own call, and the webhook in the list.
              fauxToolCall('codemode', {
                code: `const listed = JSON.stringify(await tools.monitors__list({}))
const webhook = /([0-9a-f-]{36}) \\(Home\\)/.exec(listed)[1]
await tools.monitors__watch({
  title: 'Tank full',
  text: 'The dehumidifier tank is full.',
  signals: { tank: { webhook, subject: 'binary_sensor.dehumidifier_tank_full', path: 'state' } },
  trigger: { kind: 'state', when: { signal: 'tank', is: 'on' } },
  proactivity: 'notify',
})`,
              }),
            ],
            { stopReason: 'toolUse' },
          )
        : fauxAssistantMessage("I'll tell you."),
    )
  const access: EvalAccess = {
    names: { memory: 'faux-1', reply: 'faux-1', judge: 'faux-1' },
    memory: choice,
    reply: choice,
    judge: choice,
    models,
    judgeModels: models,
  }
  const result = await runScenario(
    scenario('dehumidifier-tank'),
    access,
    createMeter(Infinity),
  )
  expect(result).toMatchObject({
    passed: true,
    fired: [10],
    replies: ["I'll tell you."],
  })
})
