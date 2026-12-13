import { formatLatest } from '@/lib/format'
import { sortSubjects } from '../../subjects'
import type { SubjectListProps } from './types'

/**
 * Every subject, people then topics, laid out as the journal is: rows have no
 * padding, so hovering underlines the name rather than filling a box.
 */
export const SubjectList = ({
  familiar,
  subjects,
  onOpen,
}: SubjectListProps) => {
  const sorted = sortSubjects(subjects)
  const groups = [
    { title: 'People', items: sorted.filter(({ kind }) => kind === 'person') },
    { title: 'Topics', items: sorted.filter(({ kind }) => kind === 'topic') },
  ].filter(({ items }) => items.length)

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground">
        Everyone and everything {familiar.name} keeps notes about. Each has a
        page: its notes, and a profile written from them each night.
      </p>
      {groups.length === 0 && (
        <p className="text-xs text-muted-foreground">Nothing yet.</p>
      )}
      {groups.map(({ title, items }) => (
        <section key={title} className="flex flex-col gap-1">
          <h4 className="flex justify-between border-b pb-1 text-xs font-medium text-muted-foreground">
            {title}
            <span className="tabular-nums">{items.length}</span>
          </h4>
          <ul>
            {items.map((subject) => (
              <li key={subject.id}>
                {/* On a phone, the line goes under the name. */}
                <button
                  type="button"
                  onClick={() => onOpen(subject.id)}
                  className="group/row grid w-full grid-cols-[1fr_auto] items-baseline gap-x-3 py-1.5 text-left md:grid-cols-[10rem_1fr_auto]"
                >
                  <span className="truncate text-sm font-medium underline-offset-4 group-hover/row:underline">
                    {subject.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground group-hover/row:text-foreground max-md:order-last max-md:col-span-2">
                    {subject.line || (subject.person && 'in the workspace')}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatLatest(subject.changed)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
