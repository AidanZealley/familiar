import { useQuery } from '@tanstack/react-query'
import { PlusIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { HourglassSpinner } from '@/components/hourglass-spinner'
import { SettingsDrawer } from '@/components/settings-drawer'
import { useDialogPage, useDialogs } from '@/lib/dialogs'
import { ConnectionDetail } from './components/connection-detail'
import { ConnectionList } from './components/connection-list'
import { ConnectionsError } from './components/connections-error'
import { CredentialsForm } from './components/credentials-form'
import { ServerForm } from './components/server-form'
import { connectionsQuery } from './query'
import { idOf, sortConnections } from './status'
import type { DrawerForm } from './types'

/**
 * Settings › Connections: the list, or the connection the dialog's page
 * names. A removed one is no longer found, so the list shows again.
 */
export const Connections = () => {
  const { data: connections, error, refetch } = useQuery(connectionsQuery)
  const id = useDialogPage()
  const { showCategory } = useDialogs()
  const show = (id: string) => void showCategory('connections', id)
  const [query, setQuery] = useState('')
  // Closing keeps the form, so it stays in the drawer as that slides out.
  const [drawer, setDrawer] = useState<{ open: boolean; form: DrawerForm }>({
    open: false,
    form: { type: 'add' },
  })
  const { form } = drawer
  const openDrawer = (form: DrawerForm) => setDrawer({ open: true, form })
  const closeDrawer = () => setDrawer({ open: false, form })

  if (!connections) {
    return error ? (
      <ConnectionsError error={error} onRetry={() => void refetch()} />
    ) : (
      <span
        role="status"
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <HourglassSpinner />
        Loading connections…
      </span>
    )
  }

  const editing =
    form.type === 'edit'
      ? connections.find((connection) => idOf(connection) === form.id)
      : undefined
  const sorted = sortConnections(connections)
  const selected = sorted.find((connection) => idOf(connection) === id)

  return (
    <>
      {selected ? (
        <ConnectionDetail
          key={idOf(selected)}
          connection={selected}
          onEdit={() => openDrawer({ type: 'edit', id: idOf(selected) })}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <Button
            variant="outline"
            className="self-start"
            onClick={() => openDrawer({ type: 'add' })}
          >
            <PlusIcon />
            Add server
          </Button>
          <ConnectionList
            connections={sorted}
            query={query}
            onQuery={setQuery}
            onSelect={show}
          />
        </div>
      )}
      <SettingsDrawer
        open={drawer.open && (form.type === 'add' || Boolean(editing))}
        onClose={closeDrawer}
        title={editing ? `Edit ${editing.title}` : 'Add an MCP server'}
        description={
          !editing
            ? "It connects in the background. Then choose which Familiars use it, in each one's Tools."
            : editing.kind === 'mcp'
              ? 'Saving reconnects it. Its tool settings and monitors stay.'
              : 'Saved keys are never shown. Enter a new one to replace it.'
        }
      >
        {form.type === 'add' ? (
          <ServerForm
            key="add"
            onSaved={(name, tokenError) => {
              show(`mcp:${name}`)
              // A token that failed to save leaves it waiting for one: ask again.
              if (tokenError) {
                openDrawer({
                  type: 'edit',
                  id: `mcp:${name}`,
                  error: tokenError,
                })
              } else {
                closeDrawer()
              }
            }}
          />
        ) : editing?.kind === 'mcp' ? (
          <ServerForm
            key={form.id}
            connection={editing}
            error={form.error}
            onSaved={closeDrawer}
          />
        ) : (
          editing && (
            <CredentialsForm
              key={form.id}
              connection={editing}
              onDone={closeDrawer}
            />
          )
        )}
      </SettingsDrawer>
    </>
  )
}
