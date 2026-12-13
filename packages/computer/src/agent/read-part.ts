import { open } from 'node:fs/promises'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { FILE_CHUNK, type AgentFile } from '../tools.ts'

/**
 * Up to `FILE_CHUNK` bytes of the file at `path` from `offset`, none at its
 * end, as a call's result. `name` is what to call it elsewhere.
 */
export async function readPart(path: string, name: string, offset: number) {
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(FILE_CHUNK),
      0,
      FILE_CHUNK,
      offset,
    )
    return {
      content: [
        {
          type: 'resource',
          resource: {
            uri: `file:///${encodeURIComponent(name)}`,
            blob: buffer.toString('base64', 0, bytesRead),
          },
        },
      ],
      structuredContent: { name, size } satisfies AgentFile,
    } satisfies CallToolResult
  } finally {
    await file.close()
  }
}
