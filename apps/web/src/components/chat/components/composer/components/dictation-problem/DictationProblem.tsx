import { ComposerNotice } from '../composer-notice'
import type { DictationProblemProps } from './types'

const actionClass = 'underline underline-offset-4 hover:no-underline'

/** Why dictating failed, keeping the recording until it's dismissed. */
export const DictationProblem = ({
  message,
  onRetry,
  onDismiss,
}: DictationProblemProps) => (
  <ComposerNotice tone="error">
    {message}{' '}
    {onRetry && (
      <>
        <button type="button" className={actionClass} onClick={onRetry}>
          Try again
        </button>{' '}
      </>
    )}
    <button type="button" className={actionClass} onClick={onDismiss}>
      Dismiss
    </button>
  </ComposerNotice>
)
