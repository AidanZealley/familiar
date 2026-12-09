import { ModelSelect } from '@/components/model-select'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import type { DecisionModelProps } from './types'

/** What the workspace's small decisions run on, or none. */
export const DecisionModel = ({
  options,
  value,
  onChange,
  disabled,
}: DecisionModelProps) => (
  <Field>
    <FieldLabel>Decision model</FieldLabel>
    <FieldDescription>
      {options.length
        ? 'A fast model for small choices, such as which Familiar you asked by voice and which memories help with a message.'
        : 'A fast model for small choices, such as which Familiar you asked by voice. Add a provider that offers one, such as OpenRouter, to use it.'}
    </FieldDescription>
    <ModelSelect
      options={options}
      value={value}
      none="None"
      onChange={onChange}
      disabled={disabled || !options.length}
    />
  </Field>
)
