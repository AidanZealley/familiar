import type { ModelOption } from '@familiar-ai/client'
import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
} from '@/components/ui/combobox'
import { InputGroupAddon } from '@/components/ui/input-group'
import { modelProvider } from '@/lib/model-providers'
import { keyOf } from '@/lib/models'
import type { ModelSearchProps } from './types'

/** A search box over a list of models, matching their providers' names too. */
export const ModelSearch = ({
  items,
  value,
  onChange,
  query,
  onQueryChange,
  inputRef,
  children,
}: ModelSearchProps) => (
  <Combobox
    inline
    open
    autoHighlight
    items={items}
    value={value}
    onValueChange={(option: ModelOption | null) => option && onChange(option)}
    isItemEqualToValue={(a: ModelOption, b: ModelOption) =>
      keyOf(a.model) === keyOf(b.model)
    }
    itemToStringLabel={({ model, name }: ModelOption) =>
      `${modelProvider(model.provider).name} ${name}`
    }
    inputValue={query}
    // Only typing searches: picking a model would fill in its name.
    onInputValueChange={(text, { reason }) => {
      if (reason === 'input-change') {
        onQueryChange(text)
      }
    }}
  >
    <ComboboxInput
      ref={inputRef}
      placeholder="Search models"
      aria-label="Search models"
      showTrigger={false}
      className="h-10 shrink-0 border-x-0 border-t-0 border-border has-[[data-slot=input-group-control]:focus-visible]:ring-0 dark:bg-transparent"
    >
      <InputGroupAddon>
        <MagnifyingGlassIcon />
      </InputGroupAddon>
    </ComboboxInput>
    <ComboboxEmpty className="flex py-0">
      <span className="py-4">No models found</span>
    </ComboboxEmpty>
    {children}
  </Combobox>
)
