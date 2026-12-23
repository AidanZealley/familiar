/** The drawer's form and, for edits, the connection it belongs to. */
export type DrawerForm =
  { type: 'add' } | { type: 'edit'; id: string; error?: string }
