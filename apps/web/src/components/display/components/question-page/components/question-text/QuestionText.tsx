import { cn } from 'cn'
import { toolName } from '@/components/chat/components/tool-call/label'
import type { QuestionTextProps } from './types'

/** What's asked, and everything it's about: a call's arguments, or a form's fields. */
export const QuestionText = ({ question, job }: QuestionTextProps) => {
  const tool = toolName(question.tool)
  const asked = question.kind === 'tool' ? `Run ${tool}?` : question.message
  const details =
    question.kind === 'tool'
      ? Object.entries(question.arguments).map(([name, value]) => ({
          name,
          // Text as it is, so a command keeps its lines and quotes.
          text:
            typeof value === 'string' ? value : JSON.stringify(value, null, 2),
        }))
      : (question.form ?? []).map(({ name, title, description }) => ({
          name: title ?? name,
          text: description,
        }))

  return (
    <div className="my-auto flex flex-col gap-4 px-8 py-6 wrap-anywhere whitespace-pre-wrap">
      {job !== undefined && (
        <p className="text-[20px]">Background job: {job}</p>
      )}
      {question.kind !== 'tool' && (
        <p className="text-[20px]">
          {question.kind === 'private' ? question.plugin : tool} asks
        </p>
      )}
      <p
        className={cn(
          'leading-[1.25]',
          asked.length > 110 ? 'text-[26px]' : 'text-[34px] font-semibold',
        )}
      >
        {asked}
      </p>
      {details.length > 0 && (
        <dl className="flex flex-col gap-3">
          {details.map(({ name, text }) => (
            <div key={name}>
              <dt className="text-[20px]">{name}</dt>
              {text && <dd className="text-[24px] leading-[1.4]">{text}</dd>}
            </div>
          ))}
        </dl>
      )}
      {question.kind === 'elicitation' && !question.form && (
        <p className="text-[20px]">
          It asked in a way Familiar can't show yet, so it can only be declined.
        </p>
      )}
    </div>
  )
}
