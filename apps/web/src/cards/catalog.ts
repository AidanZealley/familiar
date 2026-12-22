// The blocks Familiars make cards from, and what a shown card keeps. The
// daemon imports this file to offer show_card, so it must stay React-free:
// only `gencn` imports, no `@/` aliases.
import {
  Badge,
  Button,
  Card,
  Chart,
  Checkbox,
  Collapsible,
  DataTable,
  Grid,
  Heading,
  Progress,
  Select,
  Separator,
  Slider,
  Stack,
  Stat,
  Switch,
  Text,
  TextInput,
  createCatalog,
  type Spec,
} from 'gencn'

/**
 * Every block the web app has installed; `blocks.ts` pairs each with its
 * view. No Image: a card's address for one would be fetched from wherever
 * the model said, which could carry what it knows.
 */
export const catalog = createCatalog([
  Card,
  Stack,
  Grid,
  Separator,
  Heading,
  Text,
  Stat,
  Badge,
  Progress,
  Switch,
  Checkbox,
  Slider,
  Select,
  Button,
  TextInput,
  DataTable,
  Chart,
  Collapsible,
])

/** The tool a Familiar shows a card with. */
export const SHOW_CARD = 'show_card'

/** The tool that tells it how, and what a card could follow. */
export const CARD_GUIDE = 'card_guide'

/** A shown card's details: its spec as checked, which the web app draws. */
export type CardDetails = { spec: Spec }
