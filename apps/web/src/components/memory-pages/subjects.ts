import type { Subject } from '@familiar-ai/client'

/** People first, those who take part before those talked about, then topics; each by last change. */
export const sortSubjects = (subjects: Subject[]) =>
  subjects.toSorted((a, b) => rank(a) - rank(b) || b.changed - a.changed)

const rank = ({ person, kind }: Subject) =>
  person ? 0 : kind === 'person' ? 1 : 2
