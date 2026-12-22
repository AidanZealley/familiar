import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { portraitImagesQuery, portraitOf } from '@/lib/avatars'
import { coloursOf, portraitsQuery } from '@/lib/page-colours'
import { useFamiliars } from '@/lib/workspace'
import type { Character } from './types'

/**
 * Every Familiar as a display draws it. Undefined until its portraits have been
 * read, so no page changes colour once it's shown.
 */
export const useCharacters = (): Character[] | undefined => {
  const familiars = useFamiliars()
  // Read again when anyone's avatar changes: a display stays open for months,
  // so an image added since would otherwise never be found.
  const { data: images } = useQuery({
    ...portraitImagesQuery,
    queryKey: [
      ...portraitImagesQuery.queryKey,
      ...familiars.map(({ avatar }) => avatar ?? ''),
    ],
    placeholderData: (previous) => previous,
  })
  const drawn = useMemo(
    () =>
      images &&
      familiars.map((familiar) => ({
        familiar,
        portrait: portraitOf(familiar, images.names),
      })),
    [familiars, images],
  )
  const names = (drawn ?? []).flatMap(({ portrait }) =>
    portrait.kind === 'image' ? [portrait.name] : [],
  )
  const { data: read } = useQuery({
    ...portraitsQuery([...new Set(names)].sort()),
    // A Familiar's new portrait is read behind the page it has now.
    placeholderData: (previous) => previous,
  })
  return useMemo(
    () =>
      read &&
      drawn?.map(({ familiar, portrait }) => {
        const image =
          portrait.kind === 'image' ? read[portrait.name] : undefined
        return {
          familiar,
          portrait,
          strip: image?.strip,
          colours: coloursOf(familiar, portrait, image),
        }
      }),
    [drawn, read],
  )
}
