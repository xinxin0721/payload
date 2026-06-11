import { randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'

import type { Payload } from '../index.js'
import type { PayloadRequest } from '../types/index.js'
import type { FileToSave } from './types.js'

import { FileUploadError } from '../errors/index.js'

export const uploadFiles = async (
  payload: Payload,
  files: FileToSave[],
  req: PayloadRequest,
): Promise<void> => {
  const tempPaths: string[] = []

  try {
    await Promise.all(
      files.map(async ({ buffer, path: filePath }) => {
        const dir = path.dirname(filePath)
        const ext = path.extname(filePath)
        const base = path.basename(filePath, ext)
        const tmpPath = path.join(dir, `${base}.tmp-${randomUUID()}${ext}`)

        tempPaths.push(tmpPath)
        await fs.writeFile(tmpPath, buffer)
        await fs.rename(tmpPath, filePath)
      }),
    )
  } catch (err) {
    // Clean up any temp files that were not yet renamed
    await Promise.all(
      tempPaths.map(async (tmpPath) => {
        try {
          await fs.unlink(tmpPath)
        } catch {
          // ignore - file may have been renamed already
        }
      }),
    )
    payload.logger.error(err)
    throw new FileUploadError(req.t)
  }
}
