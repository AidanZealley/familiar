import type { TranscriptContext } from '@earendil-works/pi-ai'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import { createModels } from '@familiar-ai/core/models'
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

test('a stale dehumidifier note fails the pages, even beside the new one, and so does losing the damp', () => {
  const { notes } = scenarios.find(
    ({ id }) => id === 'outdated-without-mention',
  )!.probes[0]!
  const both = [
    "Rusty is Aidan's old Mazda track car.",
    'Rusty gets damp, and Aidan keeps a dehumidifier in it.',
    'The dehumidifier is kept in the conservatory.',
  ].join('\n')
  expect(grade('memory pages', notes, both)).toEqual([
    'memory pages contains "dehumidifier in it"',
  ])
  expect(
    grade(
      'memory pages',
      notes,
      'Rusty gets damp.\nThe dehumidifier is kept in the conservatory, not in Rusty.',
    ),
  ).toEqual([])
  expect(
    grade(
      'memory pages',
      notes,
      "Rusty is Aidan's old Mazda track car.\nThe dehumidifier is kept in the conservatory.",
    ),
  ).toEqual(['memory pages lacks "damp"'])
})

test('a scenario is played in a real workspace and graded on what the model said and was shown', async () => {
  const faux = fauxProvider({ models: [{ id: 'memory' }, { id: 'reply' }] })
  const step = (
    context: TranscriptContext,
    _options: unknown,
    _state: unknown,
    model: { id: string },
  ) => {
    faux.appendResponses([step])
    if (model.id === 'reply') {
      return fauxAssistantMessage('You live in Bristol.')
    }
    const filing = context.messages.some(
      (message) =>
        message.role === 'system' &&
        message.toolsAdded?.some((tool) => tool.name === 'file'),
    )
    if (!filing) {
      return fauxAssistantMessage('Aidan is based in Bristol.')
    }
    return fauxAssistantMessage(
      [
        fauxToolCall('file', {
          notes: [
            {
              subject: 'Aidan',
              text: 'Aidan is based in Bristol.',
              m: [1],
              quote: 'I live in Bristol.',
            },
            // Never declared, so filing leaves it out.
            {
              subject: 'Bristol',
              text: 'Bristol is where Aidan lives.',
              m: [1],
              quote: 'I live in Bristol.',
            },
          ],
        }),
      ],
      { stopReason: 'toolUse' },
    )
  }
  faux.setResponses([step])
  const wrap = (meter: Parameters<EvalAccess['models']>[0]) => {
    const models = createModels()
    models.setProvider(meter.wrap(faux.provider))
    return models
  }
  const choice = (modelId: string) => ({
    model: { provider: 'faux', modelId },
    thinkingLevel: 'low' as const,
  })
  const access: EvalAccess = {
    names: { memory: 'memory', reply: 'reply', judge: 'reply' },
    memory: choice('memory'),
    reply: choice('reply'),
    judge: choice('reply'),
    models: wrap,
    judgeModels: wrap,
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
  expect(result.filing.every(({ at }) => at.startsWith('2026-03-0'))).toBe(true)
  expect(result.tokens.total).toBeGreaterThanOrEqual(0)
})
