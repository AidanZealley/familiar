import type { CategoryBodyProps } from './types'

/** What a category's for, and its settings, which fill the rest of its height; or the page open within it. */
export const CategoryBody = ({ category, page }: CategoryBodyProps) => (
  <section
    aria-label={page?.label ?? category.label}
    className="flex min-h-full flex-col gap-6 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:p-6 md:pt-3"
  >
    {category.description && !page && (
      <p className="text-xs text-muted-foreground">{category.description}</p>
    )}
    <div className="flex flex-1 flex-col">{category.content}</div>
  </section>
)
