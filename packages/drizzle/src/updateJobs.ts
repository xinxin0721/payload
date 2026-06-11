import type { UpdateJobs, Where } from 'payload'

import { sql } from 'drizzle-orm'
import toSnakeCase from 'to-snake-case'

import type { DrizzleAdapter } from './types.js'

import { buildQuery } from './queries/buildQuery.js'
import { findMany } from './find/findMany.js'
import { upsertRow } from './upsertRow/index.js'
import { shouldUseOptimizedUpsertRow } from './upsertRow/shouldUseOptimizedUpsertRow.js'
import { getPrimaryDb } from './utilities/getPrimaryDb.js'
import { getTransaction } from './utilities/getTransaction.js'

export const updateJobs: UpdateJobs = async function updateMany(
  this: DrizzleAdapter,
  { id, data, limit: limitArg, req, returning, sort: sortArg, where: whereArg },
) {
  if (
    !(data?.log as object[])?.length &&
    !(data.log && typeof data.log === 'object' && '$push' in data.log)
  ) {
    delete data.log
  }

  const whereToUse: Where = id ? { id: { equals: id } } : whereArg
  const limit = id ? 1 : limitArg

  const collection = this.payload.collections['payload-jobs'].config
  const tableName = this.tableNameMap.get(toSnakeCase(collection.slug))
  const sort = sortArg !== undefined && sortArg !== null ? sortArg : collection.defaultSort

  const useOptimizedUpsertRow = shouldUseOptimizedUpsertRow({
    data,
    fields: collection.flattenedFields,
  })

  if (useOptimizedUpsertRow && id) {
    const db = getPrimaryDb(this, await getTransaction(this, req))

    const result = await upsertRow({
      id,
      adapter: this,
      collectionSlug: 'payload-jobs',
      data,
      db,
      fields: collection.flattenedFields,
      ignoreResult: returning === false,
      operation: 'update',
      req,
      tableName,
    })

    return returning === false ? null : [result]
  }

  const isClaim = !id && data.processing === true

  const db = getPrimaryDb(this, await getTransaction(this, req))

  if (isClaim) {
    // Atomic claim: UPDATE with subquery ensures only unclaimed jobs are selected.
    // FOR UPDATE SKIP LOCKED (Postgres) prevents concurrent workers from selecting the same rows.
    const isPostgres = this.name === 'postgres' || this.name === 'vercel-postgres'
    const claimQuery: Where = { ...(whereToUse ?? {}), processing: { equals: false } }
    const { where, orderBy } = buildQuery({
      adapter: this,
      fields: collection.flattenedFields,
      sort,
      tableName,
      where: claimQuery,
    })

    const orderBySQL = orderBy?.length
      ? orderBy.map(({ column, order }) => order(column))
      : []

    const processingVal = data.processing === true ? 'TRUE' : 'FALSE'
    const updatedAtVal = data.updatedAt ?? new Date().toISOString()

    let updateSQL: ReturnType<typeof sql>

    if (isPostgres) {
      // Postgres: CTE with FOR UPDATE SKIP LOCKED prevents concurrent claim
      updateSQL = sql`
        WITH eligible AS (
          SELECT id FROM ${sql.raw(`"${tableName}"`)}
          ${where ? sql`WHERE ${where}` : sql``}
          ${orderBySQL.length ? sql`ORDER BY ${sql.join(orderBySQL, sql`, `)}` : sql``}
          LIMIT ${limit ?? 10}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${sql.raw(`"${tableName}"`)} SET processing = ${sql.raw(processingVal)}, updated_at = ${updatedAtVal}
        WHERE id IN (SELECT id FROM eligible)
        RETURNING id
      `
    } else {
      // SQLite: processing=false condition prevents double claim; no FOR UPDATE support
      updateSQL = sql`
        UPDATE ${sql.raw(`"${tableName}"`)} SET processing = ${sql.raw(processingVal)}, updated_at = ${updatedAtVal}
        WHERE id IN (
          SELECT id FROM ${sql.raw(`"${tableName}"`)}
          ${where ? sql`WHERE ${where}` : sql``}
          ${orderBySQL.length ? sql`ORDER BY ${sql.join(orderBySQL, sql`, `)}` : sql``}
          LIMIT ${limit ?? 10}
        )
        RETURNING id
      `
    }

    let returnedIDs: (number | string)[] = []

    if (isPostgres) {
      const rows = await this.execute({ db, sql: updateSQL })
      returnedIDs = ((rows as any)?.rows ?? []).map((row: any) => row.id)
    } else {
      // SQLite / D1: use execute and handle result format
      const result = await this.execute({ db, sql: updateSQL })
      returnedIDs = ((result as any)?.rows ?? []).map((row: any) => row.id)
    }

    if (!returnedIDs.length) {
      return returning === false ? null : []
    }

    if (returning === false) {
      return null
    }

    // Fetch full rows by claimed IDs
    const fullResult = await findMany({
      adapter: this,
      collectionSlug: 'payload-jobs',
      fields: collection.flattenedFields,
      limit: returnedIDs.length,
      pagination: false,
      req,
      sort,
      tableName,
      where: { id: { in: returnedIDs } },
    })

    return fullResult.docs
  }

  // Non-claiming batch update (e.g. releasing jobs, updating logs)
  const jobs = await findMany({
    adapter: this,
    collectionSlug: 'payload-jobs',
    fields: collection.flattenedFields,
    limit: id ? 1 : limit,
    pagination: false,
    req,
    sort,
    tableName,
    where: whereToUse,
  })
  if (!jobs.docs.length) {
    return []
  }

  const results = []

  // TODO: We need to batch this to reduce the amount of db calls. This can get very slow if we are updating a lot of rows.
  for (const job of jobs.docs) {
    const updateData = useOptimizedUpsertRow
      ? data
      : {
          ...job,
          ...data,
        }

    const result = await upsertRow({
      id: job.id,
      adapter: this,
      collectionSlug: 'payload-jobs',
      data: updateData,
      db,
      fields: collection.flattenedFields,
      ignoreResult: returning === false,
      operation: 'update',
      req,
      tableName,
    })

    results.push(result)
  }

  if (returning === false) {
    return null
  }

  return results
}
