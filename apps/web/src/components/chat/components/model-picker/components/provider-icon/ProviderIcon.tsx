import { modelProvider } from '@/lib/model-providers'
import type { ProviderIconProps } from './types'

/** A model provider's logo, or its initial if the app has none. */
export const ProviderIcon = ({ provider }: ProviderIconProps) => {
  const { name, mark } = modelProvider(provider)
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden
      className="size-4 shrink-0"
    >
      {mark ? (
        <path d={mark} />
      ) : (
        <text
          x="12"
          y="19"
          textAnchor="middle"
          className="font-mono text-[20px] font-semibold"
        >
          {name[0]?.toUpperCase()}
        </text>
      )}
    </svg>
  )
}
