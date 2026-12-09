import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '@/components/usage-page'

/** What the Familiars' model calls cost. */
export const Route = createFileRoute('/usage')({ component: UsagePage })
