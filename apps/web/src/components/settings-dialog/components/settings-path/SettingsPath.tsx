import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { SettingsPathProps } from './types'

/** The category, then the page open within it, which switches to its others. */
export const SettingsPath = ({ category, page, onShow }: SettingsPathProps) => (
  <Breadcrumb className="min-w-0">
    <BreadcrumbList className="flex-nowrap font-heading text-sm">
      {page ? (
        <>
          <BreadcrumbItem className="shrink-0">
            <BreadcrumbLink
              render={
                <button type="button" onClick={() => onShow(category.id)} />
              }
              className="-mx-1.5 px-1.5 py-1 hover:bg-muted"
            >
              {category.label}
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-current="page"
                className="-mx-1.5 flex min-w-0 items-center gap-1.5 px-1.5 py-1 font-medium text-foreground hover:bg-muted aria-expanded:bg-muted"
              >
                <span className="truncate">{page.label}</span>
                <CaretDownIcon className="size-3 shrink-0 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="max-h-80 w-56">
                {category.pages?.map((each) => (
                  <DropdownMenuItem
                    key={each.id}
                    onClick={() => onShow(category.id, each.id)}
                  >
                    {each.media}
                    <span className="flex-1 truncate">{each.label}</span>
                    {each.id === page.id && <CheckIcon />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </BreadcrumbItem>
        </>
      ) : (
        <BreadcrumbItem>
          <BreadcrumbPage className="font-medium">
            {category.label}
          </BreadcrumbPage>
        </BreadcrumbItem>
      )}
    </BreadcrumbList>
  </Breadcrumb>
)
