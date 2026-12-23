import { JOB_LIMITS } from './jobs.ts'

/** What jobs are told, and what the chat is told of them. */

/** How what a job is told starts, as the model reads it. */
export const formatJobInput = (title: string, text: string) =>
  `[Background job ${JSON.stringify(title)}]\n${text}`

/** `formatJobInput` read back, or undefined for text it didn't write. */
export const readJobInput = (text: string) => {
  const match = /^\[Background job (".*")\]\n([\s\S]*)$/.exec(text)
  return match
    ? { title: JSON.parse(match[1]) as string, text: match[2] }
    : undefined
}

/** A job's standing instructions, after the Familiar's own persona and tools. */
export const jobInstructions = (maxSteps: number) =>
  `You're doing one job in the background, while your own chat with people goes on without you. Nobody is reading along: people see nothing you write here, and you can't ask them anything. Do the job as briefed; where the brief leaves something open, make a sensible choice and say so in your report. You can search your memory for what you need.

A later message here is a change to the job from the person who asked for it. Follow it from where you are.

You have at most ${maxSteps} rounds of tool calls. For anything long, save your work as you go, somewhere it can be picked up from, so nothing is lost if you run out. If a tool is refused, the person said no: do what you can without it.

When you're done, or can't go on, stop calling tools and answer with your report, in at most ${Math.round(JOB_LIMITS.report / 6)} words. It goes to your chat, where you'll tell people about it, and it's all your chat will know of the job: what came of it, where anything you made is, what you chose, and what's left. Files and images you sent for the person go with it.`

/** What a job that has taken all its steps is asked, with its tools refused. */
export const OUT_OF_STEPS =
  "You've used all your rounds of tool calls, so no more tools will run. Write your report now: what's done, where it's saved, and what's left to do."

/** Why the chat's use of an exclusive tool is refused while a job runs. */
export const jobHolds = (title: string) =>
  `Your background job ${JSON.stringify(title)} has this to itself until it ends. You can still look. Pass a change on with tell_job, or stop it with stop_job.`

/** What the chat knows of jobs, beyond its tools' descriptions. */
export const CHAT_GUIDANCE =
  "You can do one long job in the background with start_job, so the chat isn't held up. A message starting [Your background job …] is that job's report, written by you as you did it, not by a person: tell people what came of it in your own words, as briefly as it deserves."
