/** What the files a message carries may be. */
export const FILE_LIMITS = {
  /** Files per message. */
  count: 10,
  /** Bytes a file may have. */
  bytes: 256 * 1024 * 1024,
} as const

/** A stored file's ID, as its store gives it, unguessable: knowing it is access. */
export type FileId = string

/** A file as a message refers to it. */
export type FileRef = {
  id: FileId
  name: string
  /** In bytes. */
  size: number
}

/**
 * Where a host keeps the files people and Familiars send, such as a folder. A file never
 * changes once saved, and the store decides when to remove it: messages
 * outlive it and keep its name and size.
 */
export type FileStore = {
  /**
   * Keeps a file and answers its ref once it's complete, under a new ID.
   * `name` and `bytes` come from whoever sends it: the store chooses the
   * place and the name to keep. If `bytes` fails, so does this, keeping
   * nothing. Rejects with a FileError `full` when it can take no more.
   */
  save(name: string, bytes: AsyncIterable<Uint8Array>): Promise<FileRef>
  /** A kept file, its bytes read only once iterated, or undefined if there's none. */
  open(
    id: FileId,
  ): Promise<(FileRef & { bytes: AsyncIterable<Uint8Array> }) | undefined>
}

/**
 * Why a file was refused, as data for hosts to word:
 * - `too-large`: more than `FILE_LIMITS.bytes`.
 * - `full`: the host's store can take no more for now.
 * - `missing`: a message names a file that's no longer kept.
 * - `unavailable`: this host takes no files.
 */
export type FileErrorCode = 'too-large' | 'full' | 'missing' | 'unavailable'

/** Plain words for each code, for callers that don't word them themselves. */
const MESSAGES: Record<FileErrorCode, string> = {
  'too-large': `That file is over ${FILE_LIMITS.bytes / 1024 / 1024} MB.`,
  full: 'There is no room for more files for now.',
  missing: 'A file this message names is no longer kept; upload it again.',
  unavailable: 'This host takes no files.',
}

/** A file refused, or a message naming one that isn't kept; nothing changed. */
export class FileError extends Error {
  readonly code: FileErrorCode
  constructor(code: FileErrorCode, message = MESSAGES[code]) {
    super(message)
    this.code = code
  }
}
