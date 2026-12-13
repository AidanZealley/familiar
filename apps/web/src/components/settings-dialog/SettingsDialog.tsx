import {
  CaretLeftIcon,
  MagnifyingGlassIcon,
  XIcon,
} from '@phosphor-icons/react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import { useDialogCategory, useDialogPage, useDialogs } from '@/lib/dialogs'
import { useIsPhone } from '@/lib/media'
import { CategoryBody } from './components/category-body'
import { CategoryList } from './components/category-list'
import { SettingsPath } from './components/settings-path'
import type { SettingsDialogProps, SettingsItem } from './types'

const matches = (
  item: SettingsItem & { description?: ReactNode },
  query: string,
) =>
  [
    item.label,
    typeof item.description === 'string' ? item.description : '',
    item.keywords ?? '',
  ]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase())

/**
 * The one settings shell: a searchable list of categories, and the chosen
 * one beside it under its path. On a phone it fills the screen: the list, then
 * each category, and each page within one, as a screen with Back. The URL owns
 * which category and page are shown, so a link can open either.
 */
export const SettingsDialog = ({
  title,
  media,
  groups,
}: SettingsDialogProps) => {
  const isPhone = useIsPhone()
  const category = useDialogCategory()
  const { showCategory, close } = useDialogs()
  const [query, setQuery] = useState('')
  const results = useRef<HTMLDivElement>(null)
  const all = groups.flatMap((group) => group.categories ?? [])
  const current =
    all.find((each) => each.id === category) ?? (isPhone ? undefined : all[0])
  const pageId = useDialogPage()
  // One that's gone, such as a removed connection, leaves its category showing.
  const page = current?.pages?.find((each) => each.id === pageId)
  const scroller = useRef<HTMLDivElement>(null)
  // Each page starts at its top. Not a key, which would lose the category's
  // own state, such as a search or an open form.
  useLayoutEffect(() => {
    scroller.current?.scrollTo(0, 0)
  }, [current?.id, page?.id])
  const visible = groups
    .map((group) => ({
      ...group,
      categories: group.categories?.filter((each) => matches(each, query)),
      actions: group.actions?.filter((each) => matches(each, query)),
    }))
    .filter((group) => group.categories?.length || group.actions?.length)

  const list = (
    <div className="flex flex-col gap-3">
      <InputGroup>
        <InputGroupAddon>
          <MagnifyingGlassIcon />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          placeholder="Search settings"
          aria-label="Search settings"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // The first result, as a click does: a category shows, an action acts.
            if (event.key === 'Enter') {
              results.current?.querySelector('button')?.click()
            }
          }}
        />
      </InputGroup>
      <div ref={results}>
        <CategoryList
          groups={visible}
          current={current?.id}
          onShow={showCategory}
        />
      </div>
      {visible.length === 0 && (
        <p className="px-2 py-4 text-xs text-muted-foreground">
          No settings match “{query.trim()}”.
        </p>
      )}
    </div>
  )

  const heading = (label: string) => (
    <>
      <DialogTitle className="min-w-0 truncate font-heading text-sm font-medium">
        {label}
      </DialogTitle>
      <DialogDescription className="sr-only">
        {title}, by category.
      </DialogDescription>
    </>
  )
  const closeButton = (
    <DialogClose
      render={
        <Button
          variant="ghost"
          size="icon-lg"
          className="ml-auto"
          aria-label="Close"
        />
      }
    >
      <XIcon />
    </DialogClose>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogContent
        showCloseButton={false}
        className="flex flex-col gap-0 overflow-hidden p-0 max-md:inset-0 max-md:h-(--app-height) max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:ring-0 md:h-[min(44rem,calc(100dvh-4rem))] md:max-w-4xl md:flex-row"
      >
        {isPhone ? (
          <>
            {/* It fills the screen, so its header matches the app's. Its
                buttons' icons, not their padding, line up with the content:
                the close button's 10px inset is inside the right padding. */}
            <header className="flex h-(--chrome) shrink-0 items-center gap-2 border-b pt-(--status-bar) pr-1.5 pl-4">
              {current ? (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={page ? current.label : 'All settings'}
                  className="-ml-2.5"
                  onClick={() => showCategory(page && current.id)}
                >
                  <CaretLeftIcon />
                </Button>
              ) : (
                media
              )}
              {heading(page?.label ?? current?.label ?? title)}
              {closeButton}
            </header>
            <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
              {current ? (
                <CategoryBody category={current} page={page} />
              ) : (
                <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  {list}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <aside className="flex w-60 shrink-0 flex-col gap-3 overflow-y-auto bg-muted/50 p-3">
              <div className="flex h-8 shrink-0 items-center gap-2">
                {media}
                {heading(title)}
              </div>
              {list}
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
              {/* No rule beneath: what scrolls under it fades out, short of
                  the scrollbar. */}
              <header className="relative z-10 flex h-14 shrink-0 items-center gap-2 pr-3 pl-6 after:pointer-events-none after:absolute after:top-full after:right-4 after:left-0 after:h-3 after:bg-linear-to-b after:from-popover after:to-transparent">
                {current && (
                  <SettingsPath
                    category={current}
                    page={page}
                    onShow={showCategory}
                  />
                )}
                {closeButton}
              </header>
              <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
                {current && (
                  <CategoryBody
                    key={current.id}
                    category={current}
                    page={page}
                  />
                )}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
