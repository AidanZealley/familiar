import {
  AUTO_CODE_TOKENS,
  type McpConnectionInfo,
  type McpMode,
} from '@familiar-ai/client'
import { useMutation } from '@tanstack/react-query'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from '@/components/ui/field'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { workspace } from '@/lib/familiar'
import { formatTokens } from '@/lib/format'
import type { ToolModeProps } from './types'

type Choice = McpMode | 'auto'

const choices: { value: Choice; label: string; description: string }[] = [
  { value: 'auto', label: 'Auto', description: 'Code mode when it’s heavy.' },
  { value: 'eager', label: 'Eager', description: 'Offered on every request.' },
  { value: 'code', label: 'Code', description: 'Called from short scripts.' },
]

/** Why its tools reach the model the way they do, from core's numbers. */
const reasonOf = ({
  mode,
  effectiveMode,
  weight,
  tools,
}: McpConnectionInfo) => {
  const count = tools.filter((tool) => tool.enabled).length
  const theirs = `Its ${count} ${count === 1 ? 'tool' : 'tools'}`
  const cost = formatTokens(weight)
  if (!mode) {
    return effectiveMode === 'code'
      ? `Auto: code mode. ${theirs} would add ${cost} to every request.`
      : `Auto: eager. ${theirs} add ${cost} to every request.`
  }
  return mode === 'code'
    ? `${theirs} cost each request one line instead of ${cost}.`
    : `${theirs} add ${cost} to every request.`
}

/**
 * How the server's tools reach the model: chosen, or left to their weight.
 * Saved on the server; the list refreshes with core's new reason.
 */
export const ToolMode = ({ connection }: ToolModeProps) => {
  const setMode = useMutation({
    mutationKey: ['connections'],
    mutationFn: (choice: Choice) =>
      workspace.mcp.setMode(connection.name, choice === 'auto' ? null : choice),
  })
  // The choice being saved shows at once; the reason follows the refresh.
  const chosen: Choice = setMode.isPending
    ? setMode.variables
    : (connection.mode ?? 'auto')
  const known = connection.status.type === 'connected'
  const heavy =
    connection.mode === 'eager' && connection.weight > AUTO_CODE_TOKENS

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">Tool mode</h3>
      <RadioGroup
        aria-label="Tool mode"
        value={chosen}
        onValueChange={(choice: Choice) => setMode.mutate(choice)}
        className="sm:grid-cols-3"
      >
        {choices.map(({ value, label, description }) => (
          <FieldLabel key={value}>
            <Field orientation="horizontal">
              <RadioGroupItem value={value} />
              <FieldContent>
                <FieldTitle>{label}</FieldTitle>
                <FieldDescription>{description}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
      <p
        className={
          heavy ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
        }
        aria-live="polite"
      >
        {!known
          ? 'Its weight is known once it connects.'
          : heavy
            ? `Every request carries ${formatTokens(connection.weight)} of its tools. Code mode would carry one line.`
            : reasonOf(connection)}
      </p>
      {setMode.error && (
        <p role="alert" className="text-sm text-destructive">
          {setMode.error.message}
        </p>
      )}
    </section>
  )
}
