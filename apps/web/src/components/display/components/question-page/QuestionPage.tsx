import { useRoomStore } from '@familiar-ai/client/react'
import { HouseIcon } from '@phosphor-icons/react'
import { useMutation } from '@tanstack/react-query'
import { pageStyle } from '../../page-style'
import { Figure } from '../figure'
import { NameLine } from '../name-line'
import { PageKey } from '../page-key'
import { useStage } from '../stage/size'
import { QuestionText } from './components/question-text'
import { ScrollArea } from './components/scroll-area'
import { repliesTo, type Reply } from './replies'
import type { QuestionPageProps } from './types'

/**
 * What a Familiar is waiting for the person to answer, over the whole page.
 * It's answered in the chat, which takes the question away once it has been.
 */
export const QuestionPage = ({
  character,
  question,
  onHome,
}: QuestionPageProps) => {
  const { touch } = useStage()
  const { familiar, colours } = character
  const store = useRoomStore()
  const { mutate, isPending, isSuccess, error } = useMutation({
    mutationFn: ({ answer }: Reply) => store.answer(question, answer),
    // Never held back to be sent later, when nobody's looking.
    networkMode: 'always',
  })
  const replies = repliesTo(question)
  const isAnswered = isPending || isSuccess

  return (
    <div className="flex h-full" style={pageStyle(colours)}>
      <div className="flex shrink-0 items-end">
        <Figure character={character} size={320} />
      </div>
      <section
        aria-label={`Question from ${familiar.name}`}
        className="flex min-w-0 flex-1 flex-col border-l border-(--divider)"
      >
        <NameLine
          name={familiar.name}
          mood="idle"
          className="h-[72px] border-b border-(--divider) px-8"
        />
        <ScrollArea>
          <QuestionText question={question} />
          {!!replies?.choices.length && (
            <ul className="divide-y divide-(--divider) border-t border-(--divider)">
              {replies.choices.map((reply, index) => (
                <li key={index}>
                  {touch ? (
                    <PageKey
                      label={reply.label}
                      onClick={() => mutate(reply)}
                      disabled={isAnswered}
                      className="h-auto min-h-[72px] w-full animate-safe-arrival justify-items-start px-8 py-3 text-left text-[26px] font-semibold wrap-anywhere"
                    >
                      {reply.label}
                    </PageKey>
                  ) : (
                    <p className="px-8 py-3 text-[26px] font-semibold wrap-anywhere">
                      {reply.label}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </ScrollArea>
        {error && (
          <p
            role="alert"
            className="shrink-0 border-t border-(--divider) px-8 py-3 text-[20px]"
          >
            {error.message}
          </p>
        )}
        <div className="flex shrink-0 divide-x divide-(--divider) border-t border-(--divider)">
          {touch && replies ? (
            replies.usual.map((reply) => (
              <PageKey
                key={reply.label}
                label={reply.label}
                onClick={() => mutate(reply)}
                disabled={isAnswered}
                className="flex-1 animate-safe-arrival text-[23px] font-semibold"
              >
                {reply.label}
              </PageKey>
            ))
          ) : (
            <p className="flex h-[72px] flex-1 items-center px-8 text-[23px] font-semibold">
              Answer in the app
            </p>
          )}
          {touch && (
            <PageKey
              label="Home"
              onClick={onHome}
              className="w-[120px] shrink-0"
            >
              <HouseIcon />
            </PageKey>
          )}
        </div>
      </section>
    </div>
  )
}
