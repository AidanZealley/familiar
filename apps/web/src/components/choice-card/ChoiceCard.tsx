import { RadioGroupItem } from '@/components/ui/radio-group'
import type { ChoiceCardProps } from './types'

/**
 * One option of a single choice, as a bordered card: a radio, its title and
 * description, and anything that belongs to it below. Place them in a
 * `RadioGroup`, which owns the value; the card takes its chosen look from
 * its radio, so nothing else has to say which is chosen.
 */
export const ChoiceCard = ({
  value,
  title,
  description,
  children,
}: ChoiceCardProps) => (
  <div className="border not-has-[>label>[data-checked]]:hover:bg-muted/50 has-[>label>[data-checked]]:border-primary">
    <label className="flex cursor-pointer items-start gap-3 p-3 has-data-disabled:cursor-default">
      <RadioGroupItem value={value} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-2 text-xs/4 font-medium">
          {title}
        </span>
        {description && (
          <span className="text-xs/relaxed text-muted-foreground [&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-foreground">
            {description}
          </span>
        )}
      </span>
    </label>
    {children && (
      <div className="flex flex-col divide-y border-t *:p-3 *:pl-10">
        {children}
      </div>
    )}
  </div>
)
