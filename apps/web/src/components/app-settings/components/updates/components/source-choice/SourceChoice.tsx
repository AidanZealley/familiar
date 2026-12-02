import { ChoiceCard } from '@/components/choice-card'
import { Badge } from '@/components/ui/badge'
import { RadioGroup } from '@/components/ui/radio-group'
import { sourceNames, updateFor, type UpdateSource } from '@/lib/updates'
import type { SourceChoiceProps } from './types'

/**
 * Where to update from: the current source first, saying whether it has an
 * update, then the other, each with its latest version.
 */
export const SourceChoice = ({
  current,
  chosen,
  onChoose,
  version,
  available,
}: SourceChoiceProps) => {
  const sources: UpdateSource[] =
    current === 'main' ? ['main', 'release'] : ['release', 'main']
  return (
    <RadioGroup
      aria-label="Update from"
      value={chosen}
      onValueChange={(source) => onChoose(source as UpdateSource)}
      className="gap-1.5"
    >
      {sources.map((source) => {
        const latest = available?.[source]
        return (
          <ChoiceCard
            key={source}
            value={source}
            title={
              <>
                {sourceNames[source]}
                {/* Whether there's something to install, at a glance. */}
                {source === current &&
                  latest &&
                  (updateFor({ version, source }, available) ? (
                    <Badge variant="info">Update available</Badge>
                  ) : (
                    <Badge variant="secondary">Up to date</Badge>
                  ))}
              </>
            }
            description={
              <span className="block truncate font-mono">
                {latest
                  ? `${latest}${latest === version ? ' · running' : ''}`
                  : available
                    ? 'Version unknown'
                    : 'Checking…'}
              </span>
            }
          />
        )
      })}
    </RadioGroup>
  )
}
