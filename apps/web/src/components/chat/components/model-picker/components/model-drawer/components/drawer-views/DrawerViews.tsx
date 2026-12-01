import type { ModelOption } from '@familiar-ai/client'
import { CaretLeftIcon, CaretRightIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  ComboboxCollection,
  ComboboxGroup,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from '@/components/ui/combobox'
import { DrawerTitle } from '@/components/ui/drawer'
import { modelProvider } from '@/lib/model-providers'
import { keyOf, LEVEL_NAMES, shortName } from '@/lib/models'
import type { ModelChoiceProps } from '../../../../types'
import { ModelSearch, type ModelGroup } from '../../../model-search'
import { ProviderIcon } from '../../../provider-icon'
import { ReasoningList } from '../../../reasoning-list'

/**
 * Every provider's models in sections, over the current one's reasoning
 * level, which opens the levels in the models' place.
 */
export const DrawerViews = ({
  options,
  current,
  level,
  defaultLevel,
  onModelChange,
  onLevelChange,
}: ModelChoiceProps) => {
  const [view, setView] = useState<'models' | 'reasoning'>('models')
  const [query, setQuery] = useState('')

  if (view === 'reasoning') {
    return (
      <>
        <header className="relative flex h-10 shrink-0 items-center justify-center border-b">
          <Button
            variant="ghost"
            size="icon-lg"
            className="absolute left-1"
            aria-label="Back to models"
            autoFocus
            onClick={() => setView('models')}
          >
            <CaretLeftIcon />
          </Button>
          <DrawerTitle className="text-xs font-normal text-muted-foreground">
            Reasoning
          </DrawerTitle>
        </header>
        <ReasoningList
          model={current}
          value={level}
          defaultLevel={defaultLevel}
          onChange={onLevelChange}
        />
      </>
    )
  }

  const groups: ModelGroup[] = [
    ...new Set(options.map(({ model }) => model.provider)),
  ].map((provider) => ({
    provider,
    items: options.filter(({ model }) => model.provider === provider),
  }))

  return (
    <>
      <DrawerTitle className="sr-only">Model and reasoning</DrawerTitle>
      <ModelSearch
        items={groups}
        value={current}
        onChange={onModelChange}
        query={query}
        onQueryChange={setQuery}
      >
        <ComboboxList className="max-h-none min-h-0 flex-1 p-1">
          {(group: ModelGroup) => (
            <ComboboxGroup key={group.provider} items={group.items}>
              <ComboboxLabel className="flex items-center gap-2 px-3 pt-4">
                <ProviderIcon provider={group.provider} />
                {modelProvider(group.provider).name}
              </ComboboxLabel>
              <ComboboxCollection>
                {(option: ModelOption) => (
                  <ComboboxItem
                    key={keyOf(option.model)}
                    value={option}
                    // A touch leaves the keyboard's highlight where it was.
                    className="py-3 pl-3 text-sm pointer-coarse:data-highlighted:bg-transparent"
                  >
                    <span className="min-w-0 wrap-break-word">
                      {shortName(option)}
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ModelSearch>
      <button
        type="button"
        className="flex h-14 w-full shrink-0 items-center gap-2 border-t px-4 text-sm outline-none focus-visible:bg-accent active:bg-accent"
        onClick={() => setView('reasoning')}
      >
        Reasoning
        <span className="ml-auto text-muted-foreground">
          {LEVEL_NAMES[level]}
        </span>
        <CaretRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </>
  )
}
