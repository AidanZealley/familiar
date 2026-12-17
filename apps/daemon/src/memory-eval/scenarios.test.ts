import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { scriptedModels } from '@familiar-ai/core/models/scripted'
import { expect, test } from 'vitest'
import { createMeter, type EvalAccess } from './model.ts'
import { grade, scenarios, type Scenario } from './scenarios.ts'
import { runScenario } from './scenarios-run.ts'

test('every scenario states what it tests and grades at least one thing', () => {
  expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length)
  expect(scenarios.length).toBeGreaterThanOrEqual(9)
  for (const scenario of scenarios) {
    expect(scenario.tests).toBeTruthy()
    expect(scenario.probes.length).toBeGreaterThan(0)
    for (const probe of scenario.probes) {
      expect(
        probe.reply ?? probe.section ?? probe.recalled ?? probe.notes,
      ).toBeDefined()
    }
  }
})

test('grading is by strings alone, without regard to case', () => {
  expect(
    grade(
      'reply',
      { includes: ['Bristol'], excludes: ['Leeds'] },
      'You live in BRISTOL.',
    ),
  ).toEqual([])
  expect(
    grade(
      'reply',
      { includes: ['Bristol'], includesAny: ['x', 'y'], excludes: ['Leeds'] },
      'Still in leeds.',
    ),
  ).toEqual([
    'reply lacks "Bristol"',
    'reply has none of "x", "y"',
    'reply contains "Leeds"',
  ])
})

test('a stale phrase fails only where its line claims it, not where it denies it', () => {
  const check = { stale: ['dehumidifier in Rusty'] }
  expect(
    grade(
      'memory pages',
      check,
      'Rusty gets damp.\nAidan no longer keeps the dehumidifier in Rusty.',
    ),
  ).toEqual([])
  expect(
    grade('memory pages', check, 'Aidan keeps the dehumidifier in Rusty.'),
  ).toEqual(['memory pages claims "dehumidifier in Rusty"'])
})

test('a scenario is played in a real workspace and graded on what the model said and was shown', async () => {
  const models = () =>
    scriptedModels(
      (request) => {
        if (request.type !== 'memory') {
          return fauxAssistantMessage('You live in Bristol.')
        }
        const fact = {
          text: 'Aidan is based in Bristol.',
          m: [1],
          quote: 'I live in Bristol.',
        }
        return fauxAssistantMessage(
          [
            fauxToolCall('file', {
              // Bristol has no page, so only the first proposal should survive.
              notes: [
                { ...fact, subject: 'Aidan' },
                { ...fact, subject: 'Bristol' },
              ],
            }),
          ],
          { stopReason: 'toolUse' },
        )
      },
      { models: [{ id: 'memory' }, { id: 'reply' }] },
    )
  const choice = (modelId: string) => ({
    model: { provider: 'faux', modelId },
    thinkingLevel: 'low' as const,
  })
  const access: EvalAccess = {
    names: { memory: 'memory', reply: 'reply', judge: 'reply' },
    memory: choice('memory'),
    reply: choice('reply'),
    judge: choice('reply'),
    models,
    judgeModels: models,
  }
  const scenario: Scenario = {
    id: 'test',
    tests: 'The runner.',
    rooms: ['kitchen'],
    say: [
      { day: 0, who: 'Aidan', text: 'I live in Bristol.' },
      { day: 0, who: 'Maya', room: 'kitchen', text: 'Hello.' },
    ],
    probes: [
      {
        day: 2,
        who: 'Aidan',
        text: 'Where do I live?',
        reply: { includes: ['Bristol'], excludes: ['Leeds'] },
        notes: { includes: ['Bristol'] },
        // The section is the memory section of the prompt; its heading is Familiar's.
        section: { includes: ['What you know about the people'] },
      },
      {
        day: 2,
        who: 'Maya',
        room: 'kitchen',
        text: 'Where do I live?',
        reply: { includes: ['Leeds'] },
      },
    ],
  }
  const result = await runScenario(scenario, access, createMeter(Infinity))
  expect(result.probes.map((probe) => probe.failures)).toEqual([
    [],
    ['reply lacks "Leeds"'],
  ])
  // The question shares no searchable words with the filed note.
  expect(result.probes[0].shown.notes).toBe('')
  expect(result.probes[0].pageNotes).toBe('Aidan is based in Bristol.')
  expect(result.probes[0].shown.reply).toBe('You live in Bristol.')
  expect(result.probes[0].shown.section).toContain(
    'What you know about the people',
  )
  expect(result.passed).toBe(false)
  // What the model proposed, then what filing left out of it.
  expect(result.filing).toMatchObject([
    { file: { notes: [{ subject: 'Aidan' }, { subject: 'Bristol' }] } },
    { rejected: [{ note: 1, reason: 'unknown subject' }] },
  ])
})
