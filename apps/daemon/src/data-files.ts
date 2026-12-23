/**
 * Everything Familiar keeps in its data folder, and whether a snapshot saves
 * it. `dataPath` takes only these names, so a new file doesn't compile until
 * someone has decided. A folder counts whole.
 *
 * - `database`: saved as a clean copy, since SQLite's own files can't be
 *   copied while Familiar runs.
 * - `saved`: copied as it is.
 * - `left-out`: temporary, or made again when it's needed.
 */
export const DATA_FILES = {
  'familiar.sqlite': 'database',

  'settings.json': 'saved',
  'device-id': 'saved',
  'auth.json': 'saved',
  'secrets.json': 'saved',
  'voice.json': 'saved',
  'voices.json': 'saved',
  'vapid.json': 'saved',
  'push.json': 'saved',
  'displays.json': 'saved',
  plugins: 'saved',
  avatars: 'saved',
  // After the files it encrypts, as it's made before the first of them: a
  // snapshot, which copies in this order, then never holds one without it.
  'vault.key': 'saved',

  // Kept for days only, and large.
  exports: 'left-out',
  files: 'left-out',
  snapshots: 'left-out',
  restoring: 'left-out',
  'restoring.tmp': 'left-out',
  'daemon.lock': 'left-out',
  'update.lock': 'left-out',
  'update.json': 'left-out',
  'update.log': 'left-out',
  'update.tgz': 'left-out',
  'restore.json': 'left-out',
  // What a platform's service is made of.
  'service.log': 'left-out',
  'service.cjs': 'left-out',
  'service.vbs': 'left-out',
  'service-task.xml': 'left-out',
  'maintenance-job.vbs': 'left-out',
  'maintenance-job.xml': 'left-out',
  'maintenance-job.plist': 'left-out',
} as const satisfies Record<string, 'database' | 'saved' | 'left-out'>

export type DataFile = keyof typeof DATA_FILES

export const DATABASE = 'familiar.sqlite' satisfies DataFile

/** What a snapshot copies as it is, in the order it copies them. */
export const SAVED = (Object.keys(DATA_FILES) as DataFile[]).filter(
  (name) => DATA_FILES[name] === 'saved',
)
