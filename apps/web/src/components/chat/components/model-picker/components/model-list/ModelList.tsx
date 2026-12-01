import type { ModelOption } from '@familiar-ai/client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ComboboxItem, ComboboxList } from '@/components/ui/combobox'
import { modelProvider } from '@/lib/model-providers'
import { keyOf, shortName } from '@/lib/models'
import { ModelSearch } from '../model-search'
import { ProviderIcon } from '../provider-icon'
import type { ModelListProps } from './types'

/**
 * One provider's models, with a rail to switch provider. Searching looks
 * through every provider's.
 */
export const ModelList = ({
  options,
  value,
  onChange,
  search,
}: ModelListProps) => {
  const [provider, setProvider] = useState(value.model.provider)
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  const providers = [...new Set(options.map(({ model }) => model.provider))]
  const items = searching
    ? options
    : options.filter(({ model }) => model.provider === provider)

  return (
    <>
      {providers.length > 1 && (
        <div
          role="group"
          aria-label="Providers"
          className="no-scrollbar flex shrink-0 flex-col gap-1 overflow-y-auto border-r p-1"
        >
          {providers.map((id) => {
            const { name } = modelProvider(id)
            return (
              <Button
                key={id}
                variant="ghost"
                size="icon-lg"
                aria-label={name}
                title={name}
                aria-pressed={!searching && id === provider}
                className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                onClick={() => {
                  setProvider(id)
                  setQuery('')
                }}
              >
                <ProviderIcon provider={id} />
              </Button>
            )
          })}
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <ModelSearch
          items={items}
          value={value}
          onChange={onChange}
          query={query}
          onQueryChange={setQuery}
          inputRef={search}
        >
          <ComboboxList className="max-h-none min-h-0 flex-1 p-1 data-empty:hidden">
            {(option: ModelOption) => (
              <ComboboxItem
                key={keyOf(option.model)}
                value={option}
                className="py-2.5"
              >
                {searching && <ProviderIcon provider={option.model.provider} />}
                <span className="min-w-0 wrap-break-word">
                  {shortName(option)}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ModelSearch>
      </div>
    </>
  )
}
