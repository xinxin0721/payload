import type { PayloadRequest } from 'payload'

import type { ExportBeforeHook, ExportFieldHookEntry } from '../types.js'
import type { GetSchemaColumnsArgs } from './getSchemaColumns.js'

import { buildDisabledFieldRegex } from './buildDisabledFieldRegex.js'
import { flattenObject } from './flattenObject.js'
import { getSchemaColumns, mergeColumns } from './getSchemaColumns.js'

type BuildCSVColumnsAndRowsArgs = {
  collectionConfig: GetSchemaColumnsArgs['collectionConfig']
  disabledFields?: string[]
  docs: Record<string, unknown>[]
  exportFieldHooks: Record<string, ExportFieldHookEntry>
  fields?: string[]
  locale?: null | string
  localeCodes?: string[]
  req: PayloadRequest
}

type BuildCSVColumnsAndRowsAsyncArgs = {
  batchNumber: number
  beforeHook?: ExportBeforeHook
  originalDocs: Record<string, unknown>[]
  totalBatches: number
} & BuildCSVColumnsAndRowsArgs

type BuildCSVColumnsAndRowsResult = {
  columns: string[]
  rows: Record<string, unknown>[]
}

/**
 * Filters out disabled fields from a flattened CSV row using regex matchers.
 */
const filterDisabled = ({
  disabledMatchers,
  row,
}: {
  disabledMatchers: RegExp[]
  row: Record<string, unknown>
}): Record<string, unknown> => {
  if (disabledMatchers.length === 0) {
    return row
  }

  const filtered: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(row)) {
    const isDisabled = disabledMatchers.some((matcher) => matcher.test(key))
    if (!isDisabled) {
      filtered[key] = value
    }
  }

  return filtered
}

/**
 * Collects unique column names from all rows in insertion order.
 */
const collectDataColumns = ({ rows }: { rows: Record<string, unknown>[] }): string[] => {
  const dataColumns: string[] = []
  const seenCols = new Set<string>()

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seenCols.has(key)) {
        seenCols.add(key)
        dataColumns.push(key)
      }
    }
  }

  return dataColumns
}

/**
 * Pads each row so every column is present, filling missing columns with null.
 */
const padRows = ({
  columns,
  rows,
}: {
  columns: string[]
  rows: Record<string, unknown>[]
}): void => {
  for (const row of rows) {
    for (const col of columns) {
      if (!(col in row)) {
        row[col] = null
      }
    }
  }
}

/**
 * Synchronous CSV pipeline: flattens docs, filters disabled fields,
 * merges schema + data columns, and pads rows.
 *
 * Does not process collection-level `exportHooks.before`.
 * Use `buildCSVColumnsAndRowsAsync` when before hooks are needed.
 */
export const buildCSVColumnsAndRows = ({
  collectionConfig,
  disabledFields = [],
  docs,
  exportFieldHooks,
  fields,
  locale,
  localeCodes,
  req,
}: BuildCSVColumnsAndRowsArgs): BuildCSVColumnsAndRowsResult => {
  const schemaColumns = getSchemaColumns({
    collectionConfig,
    disabledFields,
    fields,
    locale: locale ?? undefined,
    localeCodes,
  })

  const disabledMatchers = disabledFields.map(buildDisabledFieldRegex)

  const rows = docs.map((doc) =>
    filterDisabled({
      disabledMatchers,
      row: flattenObject({
        data: doc,
        exportFieldHooks,
        fields,
        format: 'csv',
        req,
      }),
    }),
  )

  const dataColumns = collectDataColumns({ rows })
  const columns = mergeColumns(schemaColumns, dataColumns)

  padRows({ columns, rows })

  return { columns, rows }
}

/**
 * Async CSV pipeline: same as `buildCSVColumnsAndRows` but also runs the
 * collection-level `exportHooks.before` hook before finalizing columns.
 *
 * When a before hook is present and returns rows, merged columns are filtered
 * to only those actually present in the data, allowing hooks to remove columns
 * by not returning them.
 */
export const buildCSVColumnsAndRowsAsync = async ({
  batchNumber,
  beforeHook,
  collectionConfig,
  disabledFields = [],
  docs,
  exportFieldHooks,
  fields,
  locale,
  localeCodes,
  originalDocs,
  req,
  totalBatches,
}: BuildCSVColumnsAndRowsAsyncArgs): Promise<BuildCSVColumnsAndRowsResult> => {
  const schemaColumns = getSchemaColumns({
    collectionConfig,
    disabledFields,
    fields,
    locale: locale ?? undefined,
    localeCodes,
  })

  const disabledMatchers = disabledFields.map(buildDisabledFieldRegex)

  let rows = docs.map((doc) =>
    filterDisabled({
      disabledMatchers,
      row: flattenObject({
        data: doc,
        exportFieldHooks,
        fields,
        format: 'csv',
        req,
      }),
    }),
  )

  if (beforeHook && rows.length > 0) {
    rows = await beforeHook({
      batchNumber,
      data: rows,
      format: 'csv',
      originalData: originalDocs,
      req,
      totalBatches,
    })
  }

  const dataColumns = collectDataColumns({ rows })
  const mergedColumns = mergeColumns(schemaColumns, dataColumns)

  const columns =
    beforeHook && rows.length > 0
      ? mergedColumns.filter((col) => dataColumns.includes(col))
      : mergedColumns

  padRows({ columns, rows })

  return { columns, rows }
}
