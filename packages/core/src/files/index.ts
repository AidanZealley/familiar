import {
  FILE_LIMITS,
  FileError,
  type FileId,
  type FileRef,
  type FileStore,
} from './types.ts'

export * from './types.ts'

/** The files messages carry, uploaded before the message that names them. */
export type FilesApi = {
  /**
   * Keeps a file in the host's store, for a message to name. Rejects with a
   * FileError for one that's refused, or `unavailable` when the host gave
   * no store.
   */
  upload(name: string, bytes: AsyncIterable<Uint8Array>): Promise<FileRef>
}

export const createFiles = (store: FileStore | undefined): FilesApi => ({
  upload: async (name, bytes) => {
    if (!store) {
      throw new FileError('unavailable')
    }
    return store.save(name, withinLimit(bytes))
  },
})

async function* withinLimit(bytes: AsyncIterable<Uint8Array>) {
  let size = 0
  for await (const part of bytes) {
    size += part.length
    if (size > FILE_LIMITS.bytes) {
      throw new FileError('too-large')
    }
    yield part
  }
}

/**
 * Each of `ids` as a message refers to it, named and sized by the store.
 * Throws a FileError `missing` for one that isn't kept.
 */
export const fileRefs = (
  store: FileStore | undefined,
  ids: readonly FileId[],
): Promise<FileRef[]> =>
  Promise.all(
    ids.map(async (id) => {
      const file = await store?.open(id)
      if (!file) {
        throw new FileError('missing')
      }
      return { id, name: file.name, size: file.size }
    }),
  )
