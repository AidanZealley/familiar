import {
  answerFor,
  shapeOf,
  type Answer,
  type Question,
} from '@familiar-ai/client'

/** An answer one button gives. */
export type Reply = { label: string; answer: Answer }

const DECLINE: Reply = { label: 'Decline', answer: { action: 'decline' } }

/**
 * Every answer `question` can have as buttons: its own choices, and the usual
 * Approve and Decline. Undefined if it needs typing or several fields filled
 * in, or its answer is private, which is for the app.
 */
export const repliesTo = (
  question: Question,
): { choices: Reply[]; usual: Reply[] } | undefined => {
  const shape = shapeOf(question)
  if (shape.type === 'approval') {
    const approve = { label: 'Approve', answer: answerFor(question) }
    return { choices: [], usual: [approve, DECLINE] }
  }
  if (shape.type === 'unsupported') {
    return { choices: [], usual: [DECLINE] }
  }
  const [only, another] = shape.form
  if (question.kind === 'private' || only?.type !== 'choice' || another) {
    return undefined
  }
  return {
    choices: only.options.map(({ value, label }) => ({
      label,
      answer: answerFor(question, { [only.name]: value }),
    })),
    usual: [DECLINE],
  }
}
