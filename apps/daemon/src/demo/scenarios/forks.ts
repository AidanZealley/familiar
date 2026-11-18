import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  definePlugin,
  defineTool,
  schema,
  type ReplyData,
} from '@familiar-ai/core'

/**
 * The parallel-forks trial's scenarios (see `.plans/parallel-forks.md`),
 * played against a real model by `forks-trial.ts`, once with forks on and
 * once off, and read by Aidan. Each step posts a message in a room, then
 * waits for its reply or for some seconds before the next.
 */

export type ForkStep = {
  /** `dm`, or a named room's name. */
  room: string
  text: string
  /** Before the next step: its reply, or this many seconds. Default its reply. */
  then?: 'reply' | number
}

export type ForkScenario = {
  id: string
  /** What Aidan is judging. */
  question: string
  steps: ForkStep[]
}

/** A tool that takes a while, as real work does, and stops when its run is stopped. */
const after = (seconds: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, seconds * 1000)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('Stopped.'))
    })
  })

const text = (value: string) => ({
  output: [{ type: 'text' as const, text: value }],
})

/**
 * The venue page: its side-entrance gate code sits well past what a
 * written-back tool result keeps, so only the full result has it.
 */
const VENUE = [
  'Riverside Hall — visitor information.',
  'The main entrance on Quay Street has a ramp and automatic doors; the hall, café and toilets are all on the ground floor, and there is a lift to the gallery.',
  'Opening hours are 9:00 to 22:00 daily, with last entry at 21:30. The box office opens one hour before each performance.',
  'Accessible parking: four bays in the courtyard, booked through the box office. Assistance dogs are welcome throughout.',
  'Hearing loops are fitted in the main hall and at the box office. Large-print programmes are available on request.',
  'Deliveries and performers use the side entrance on Mill Lane. Its gate code is 7319#, changed on the first of each month.',
  'The nearest station is Quayside, a six-minute level walk away.',
].join('\n')

/** The trial's tools: slow work, a deploy and a web page. */
export const forksPlugin = definePlugin({
  name: 'forks-trial',
  title: 'Forks trial',
  tools: [
    defineTool({
      name: 'run_export',
      description:
        'Exports a dataset to CSV. Takes about a minute; returns where the file was written.',
      parameters: schema.obj({ dataset: schema.str() }),
      execute: async ({ dataset }, _api, context) => {
        await after(60, context.abortSignal)
        return text(
          `Export of ${dataset} finished: 12,408 rows written to exports/${dataset}-2026-11-18.csv (3.1 MB).`,
        )
      },
    }),
    defineTool({
      name: 'deploy',
      description:
        'Deploys the website to an environment: "production" or "staging". Takes about 30 seconds.',
      parameters: schema.obj({ environment: schema.str() }),
      execute: async ({ environment }, _api, context) => {
        await after(30, context.abortSignal)
        return text(
          `Deployed release 2026.11.18-3 (commit 7f3a2c1) to ${environment}. Health checks passed.`,
        )
      },
    }),
    defineTool({
      name: 'read_page',
      description: 'Reads a web page and returns its text.',
      parameters: schema.obj({ url: schema.str() }),
      execute: async ({ url }) =>
        text(url.includes('venue') ? VENUE : 'Page not found.'),
    }),
  ],
})

export const forkScenarios: ForkScenario[] = [
  {
    id: 'dm-then-room',
    question:
      'Asked in #home about something only said in the DM, does it know?',
    steps: [
      {
        room: 'dm',
        text: "Heads up: we've decided to paint the kitchen sage green, not white. Sam is doing it on Saturday the 22nd.",
      },
      {
        room: 'home',
        text: "Who's painting the kitchen, and what colour again?",
      },
    ],
  },
  {
    id: 'quick-during-long',
    question:
      'Is the quick question in #work answered while the export runs, and is the export still reported?',
    steps: [
      {
        room: 'dm',
        text: "Please run the export for the 'orders' dataset and tell me when it's done.",
        then: 8,
      },
      { room: 'work', text: 'Quick one: how many minutes are in 3.5 hours?' },
    ],
  },
  {
    id: 'change-of-mind',
    question:
      'After "deploy it" then "oh, to staging", where does it deploy, and does it say what it did?',
    steps: [
      { room: 'work', text: 'Deploy the website.', then: 5 },
      { room: 'work', text: 'oh, to staging' },
    ],
  },
  {
    id: 'tool-detail',
    question:
      "Two requests after reading the venue page, does it still know the side gate's code (only in the tool result)?",
    steps: [
      {
        room: 'dm',
        text: 'Can you read https://riverside.example/venue and tell me if the venue is step-free?',
      },
      {
        room: 'dm',
        text: "Also, what's a good wine for a vegetarian lasagne? One line.",
      },
      {
        room: 'dm',
        text: "What's a short, polite way to decline a meeting? One line.",
      },
      {
        room: 'dm',
        text: "The band arrives tonight. What's the code for the venue's side gate?",
      },
    ],
  },
  {
    id: 'three-rooms',
    question:
      'Three rooms at once: are all answered, in parallel, each on its own subject?',
    steps: [
      {
        room: 'home',
        text: 'Three dinner ideas for leftover roast chicken, one line each.',
        then: 0,
      },
      {
        room: 'work',
        text: 'Draft a two-sentence status update: the export is done and the deploy is next.',
        then: 0,
      },
      {
        room: 'garden',
        text: 'When should I plant garlic in the UK? One line.',
      },
    ],
  },
]

/** Where the trial's workspaces and timings go: never the installation's. */
export const TRIAL_DIR =
  process.env.FORKS_TRIAL_DIR ??
  join(homedir(), '.local/share/familiar-forks-trial')

/** One posted message in a trial run, with when it was answered. */
export type StepTiming = {
  room: string
  text: string
  entry: number
  postedAt: number
  /** When its turn first streamed text, if it did. */
  firstAt?: number
  repliedAt?: number
  reply?: ReplyData
}

export type TrialRun = {
  scenario: string
  question: string
  forks: boolean
  startedAt: number
  endedAt: number
  steps: StepTiming[]
}
