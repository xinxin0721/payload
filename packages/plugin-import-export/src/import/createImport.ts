import type { PayloadRequest, TypedUser } from 'payload'

import { APIError } from 'payload'

import type { ImportResult } from '../types.js'

import { applyFieldHooks } from '../utilities/applyFieldHooks.js'
import { getImportFieldFunctions } from '../utilities/getImportFieldFunctions.js'
import { parseCSV } from '../utilities/parseCSV.js'
import { parseJSON } from '../utilities/parseJSON.js'
import { removeDisabledFields } from '../utilities/removeDisabledFields.js'
import { unflattenObject } from '../utilities/unflattenObject.js'
import { createImportBatchProcessor } from './batchProcessor.js'
import { extractErrorMessage } from '../utilities/useBatchProcessor.js'

export type ImportMode = 'create' | 'update' | 'upsert'

export type Import = {
  /**
   * Number of documents to process in each batch during import
   * @default 100
   */
  batchSize?: number
  collectionSlug: string
  /**
   * If true, enabled debug logging
   */
  debug?: boolean
  file?: {
    data: Buffer
    mimetype: string
    name: string
  }
  format: 'csv' | 'json'
  id?: number | string
  /**
   * Import mode: create, update or upset
   */
  importMode: ImportMode
  matchField?: string
  /**
   * Maximum number of documents that can be imported in a single operation.
   * This value has already been resolved from the plugin config.
   */
  maxLimit?: number
  name: string
  userCollection?: string
  userID?: number | string
}

export type CreateImportArgs = {
  defaultVersionStatus?: 'draft' | 'published'
  req: PayloadRequest
} & Import

export const createImport = async ({
  batchSize = 100,
  collectionSlug,
  debug = false,
  defaultVersionStatus = 'published',
  file,
  format,
  importMode = 'create',
  matchField = 'id',
  maxLimit,
  req,
  userCollection,
  userID,
}: CreateImportArgs): Promise<ImportResult> => {
  let user: TypedUser | undefined

  if (userCollection && userID) {
    user = (await req.payload.findByID({
      id: userID,
      collection: userCollection,
      req,
    })) as TypedUser
  }

  if (!user) {
    throw new APIError('User is required for import operations', 401, null, true)
  }

  if (debug) {
    req.payload.logger.debug({
      collectionSlug,
      format,
      importMode,
      matchField,
      msg: 'Starting import process with args:',
      transactionID: req.transactionID, // Log transaction ID to verify we're in same transaction
    })
  }

  if (!collectionSlug) {
    throw new APIError('Collection slug is required', 400, null, true)
  }

  if (!file || !file?.data) {
    throw new APIError('No file data provided for import', 400, null, true)
  }

  if (debug) {
    req.payload.logger.debug({
      fileName: file.name,
      fileSize: file.data.length,
      mimeType: file.mimetype,
      msg: 'File info',
    })
  }

  const collectionConfig = req.payload.config.collections.find(
    ({ slug }) => slug === collectionSlug,
  )

  if (!collectionConfig) {
    if (!collectionSlug) {
      throw new APIError('Collection slug is required', 400, null, true)
    }
    throw new APIError(`Collection with slug ${collectionSlug} not found`, 400, null, true)
  }

  // Get disabled fields configuration
  const disabledFields =
    collectionConfig.admin?.custom?.['plugin-import-export']?.disabledFields ?? []

  const importHooks = collectionConfig.custom?.['plugin-import-export']?.importHooks

  // Get beforeImport functions for field transformations
  const importFieldHooks = getImportFieldFunctions({
    fields: collectionConfig.flattenedFields || [],
  })

  // Parse the file data
  let originalDocs: Record<string, unknown>[] | undefined
  let documents: Record<string, unknown>[]
  const rowNumbers: number[] = [] // Pre-computed row numbers for each document
  const parseErrors: ImportResult['errors'] = []

  if (format === 'csv') {
    const rawData = await parseCSV({
      data: file.data,
      req,
    })

    originalDocs = rawData
    documents = []

    // Unflatten CSV data with per-row error handling
    for (let i = 0; i < rawData.length; i++) {
      const rowNumber = i + 2 // CSV: header=line 1, first data row=line 2
      try {
        const unflattened = unflattenObject({
          data: rawData[i]!,
          fields: collectionConfig.flattenedFields ?? [],
          format,
          importFieldHooks,
          req,
        })
        if (unflattened && Object.keys(unflattened).length > 0) {
          documents.push(unflattened)
          rowNumbers.push(rowNumber)
        }
      } catch (err) {
        parseErrors.push({
          doc: rawData[i] || {},
          error: extractErrorMessage(err),
          index: i,
          rowNumber,
        })
      }
    }

    if (debug) {
      req.payload.logger.debug({
        documentCount: documents.length,
        msg: 'After unflattening CSV',
        parseErrors: parseErrors.length,
        rawDataCount: rawData.length,
      })
    }
  } else {
    const parsedDocs = parseJSON({ data: file.data, req })
    originalDocs = parsedDocs
    documents = []

    // Apply field-level import hooks for JSON format with per-row error handling
    for (let i = 0; i < parsedDocs.length; i++) {
      const rowNumber = i + 1 // JSON: first element=line 1
      try {
        const doc = applyFieldHooks({
          type: 'beforeImport',
          data: parsedDocs[i]!,
          fieldHooks: importFieldHooks,
          fields: collectionConfig.flattenedFields ?? [],
          format,
          operation: 'import',
          req,
        })
        if (doc && Object.keys(doc).length > 0) {
          documents.push(doc)
          rowNumbers.push(rowNumber)
        }
      } catch (err) {
        parseErrors.push({
          doc: parsedDocs[i] || {},
          error: extractErrorMessage(err),
          index: i,
          rowNumber,
        })
      }
    }
  }

  if (debug) {
    req.payload.logger.debug({
      msg: `Parsed ${documents.length} documents from ${format} file`,
    })
    if (documents.length > 0) {
      req.payload.logger.debug({
        doc: documents[0],
        msg: 'First document sample:',
      })
    }
  }

  // Enforce maxLimit before processing to save memory/time
  if (typeof maxLimit === 'number' && maxLimit > 0 && documents.length > maxLimit) {
    throw new APIError(
      `Import file contains ${documents.length} documents but limit is ${maxLimit}`,
      400,
      null,
      true,
    )
  }

  // Remove disabled fields from all documents
  if (disabledFields.length > 0) {
    documents = documents.map((doc) => removeDisabledFields(doc, disabledFields))
  }

  if (debug) {
    req.payload.logger.debug({
      batchSize,
      documentCount: documents.length,
      msg: 'Processing import in batches',
    })
  }

  // Create batch processor
  const processor = createImportBatchProcessor({
    batchSize,
    defaultVersionStatus,
  })

  const totalBatches = documents.length > 0 ? Math.ceil(documents.length / batchSize) : 1
  // Total rows = original file row count (including rows that failed parsing)
  const totalRows = originalDocs?.length ?? 0

  // Process import with batch processor
  const result = await processor.processImport({
    collectionSlug,
    docs: documents,
    format,
    hooks: importHooks,
    importMode,
    matchField,
    originalDocs,
    parseErrors,
    req,
    rowNumbers,
    totalBatches,
    totalRows,
    user,
  })

  if (debug) {
    req.payload.logger.info({
      errors: result.errors.length,
      imported: result.imported,
      msg: 'Import completed',
      total: result.total,
      updated: result.updated,
    })
  }

  return result
}
