import { cn } from 'cn'
import { LoadingButton } from '@/components/loading-button'
import type { VoiceTestProps } from './types'

/** Tries what's saved, and says what came of it, the size of every description. */
export const VoiceTest = ({ voice, changed, test }: VoiceTestProps) => {
  const [text, tone] = changed
    ? ['Save your changes to test them.', 'muted']
    : !voice.ready
      ? [voice.problem ?? 'Voice isn’t working.', 'bad']
      : test.isPending
        ? ['Speaking, then listening…', 'muted']
        : test.error
          ? [test.error.message, 'bad']
          : test.data !== undefined
            ? [`Heard: “${test.data}”`, 'ok']
            : ['Says a sentence, then listens to it.', 'muted']

  return (
    <div className="flex items-center gap-3">
      <p
        role="status"
        className={cn(
          'flex-1 text-xs/relaxed',
          tone === 'bad' && 'text-destructive',
          tone === 'muted' && 'text-muted-foreground',
        )}
      >
        {text}
      </p>
      <LoadingButton
        type="button"
        variant="outline"
        size="sm"
        isLoading={test.isPending}
        disabled={changed || !voice.ready}
        onClick={() => test.mutate()}
      >
        Test
      </LoadingButton>
    </div>
  )
}
