import fs from 'fs/promises'

import type { SanitizedCollectionConfig } from '../collections/config/types.js'
import type { SanitizedConfig } from '../config/types.js'
import type { FileData } from './types.js'

import { fileExists } from './fileExists.js'

type Args = {
  collectionConfig: SanitizedCollectionConfig
  config: SanitizedConfig
  newDoc: Record<string, unknown>
  oldDoc: Record<string, unknown>
}

/**
 * After a successful DB update, delete old files that are no longer referenced.
 * Compares old and new filenames to identify orphaned files.
 */
export const deleteOrphanedFiles = async ({
  collectionConfig,
  newDoc,
  oldDoc,
}: Args): Promise<void> => {
  if (!collectionConfig.upload) {
    return
  }

  const { staticDir: staticPath } = collectionConfig.upload
  const filesToDelete = new Set<string>()

  const oldFilename = oldDoc.filename as string
  const newFilename = newDoc.filename as string

  // Main file: if filename changed, old file is orphaned
  if (oldFilename && oldFilename !== newFilename) {
    filesToDelete.add(`${staticPath}/${oldFilename}`)
  }

  // Sizes: check each old size
  const oldSizes = (oldDoc.sizes as Record<string, FileData>) || {}
  const newSizes = (newDoc.sizes as Record<string, FileData>) || {}

  for (const [sizeName, oldSize] of Object.entries(oldSizes)) {
    if (!oldSize?.filename) {
      continue
    }

    const newSize = newSizes[sizeName]

    if (!newSize?.filename || newSize.filename !== oldSize.filename) {
      // Size was removed or filename changed
      filesToDelete.add(`${staticPath}/${oldSize.filename}`)
    }
  }

  for (const filePath of filesToDelete) {
    try {
      if (await fileExists(filePath)) {
        await fs.unlink(filePath)
      }
    } catch {
      // Best effort cleanup - log but don't throw
    }
  }
}
