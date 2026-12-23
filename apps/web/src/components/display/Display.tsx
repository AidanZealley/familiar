import { useEffect, useState } from 'react'
import { AppLoader } from '@/components/app-loader'
import type { Display as Added } from '@/lib/display-types'
import { showOnDisplay, useScreen } from '@/lib/displays'
import { useWorkspace } from '@/lib/familiar'
import { useNewVersion } from '@/lib/reload-notice'
import { useChat } from './chat'
import { useCharacters } from './characters'
import { DisplayHome } from './components/display-home'
import { NewScreen } from './components/new-screen'
import { Poster } from './components/poster'
import { Stage } from './components/stage'

/**
 * A screen in the home: its number until it's added in Settings, then Home, or
 * the Familiar it's pointed at. It keeps nothing of its own, so it comes back
 * as it was after a restart.
 */
export const Display = () => {
  const { state, canTalk } = useScreen()
  const characters = useCharacters()
  const ready = useWorkspace((state) => !!state.familiars && !!state.rooms)
  const lost = useWorkspace(
    ({ connection }) => connection !== 'open' && connection !== 'connecting',
  )
  const version = useNewVersion()

  useEffect(() => {
    // Nobody types here, so nothing's lost by following an update.
    if (version) {
      window.location.reload()
    }
  }, [version])

  const added = state?.kind === 'added' ? state.display : undefined
  const view = added?.view
  // One since removed leaves its display on Home.
  const pointedAt =
    view?.kind === 'familiar'
      ? characters?.find(({ familiar }) => familiar.id === view.familiar)
          ?.familiar.id
      : undefined
  // The page before stays until the next one's chat has loaded, as what's in it
  // decides how that page is laid out.
  const { transcript } = useChat(pointedAt)
  const isLoaded =
    !!added &&
    ready &&
    !!characters &&
    (pointedAt === undefined || !!transcript)
  const [page, setPage] = useState<Added>()
  if (isLoaded && page !== added) {
    setPage(added)
  }

  if (state?.kind === 'new') {
    return (
      <Stage lost={lost}>
        <NewScreen code={state.code} />
      </Stage>
    )
  }
  if (!state || !characters || !page) {
    return <AppLoader />
  }
  const { id } = state.display
  const { view: seen } = page
  const shown =
    seen.kind === 'familiar' &&
    characters.find(({ familiar }) => familiar.id === seen.familiar)

  return (
    <Stage lost={lost}>
      {shown ? (
        <Poster
          key={shown.familiar.id}
          character={shown}
          view={seen}
          shown={page.shown}
          display={id}
          canTalk={canTalk}
          onHome={() => void showOnDisplay(id, { kind: 'home' })}
        />
      ) : (
        <DisplayHome
          characters={characters}
          onPick={(familiar) =>
            void showOnDisplay(id, {
              kind: 'familiar',
              familiar,
              computer: null,
            })
          }
        />
      )}
    </Stage>
  )
}
