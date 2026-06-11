# Import Per-Row Error Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix CSV import so that invalid rows are skipped with correct row numbers while valid rows are still created.

**Architecture:** Pre-compute per-row metadata (original index, row number, parse errors) in `createImport.ts` before passing to the batch processor. The batch processor accepts this metadata to produce correctly-numbered error reports. Summary writers use the new `rowNumber` field.

**Tech Stack:** TypeScript, Payload CMS, Vitest, csv-parse

**Spec:** `docs/superpowers/specs/2026-06-11-import-per-row-error-handling-design.md`

---

## File Map

| File | Action | Responsibility |
|---|---|---|
| `packages/plugin-import-export/src/types.ts:31-40` | Modify | Add `rowNumber` to `ImportResult.errors` |
| `packages/plugin-import-export/src/import/createImport.ts:136-165` | Modify | Per-row unflatten with try-catch, track original indices and row numbers |
| `packages/plugin-import-export/src/import/createImport.ts:218-238` | Modify | Pass new fields to batch processor, override `total` |
| `packages/plugin-import-export/src/import/batchProcessor.ts:49-67` | Modify | Add `parseErrors`, `rowNumbers`, `totalRows` to `ImportProcessOptions` |
| `packages/plugin-import-export/src/import/batchProcessor.ts:189-196` | Modify | Use `rowNumbers` array for row number lookup |
| `packages/plugin-import-export/src/import/batchProcessor.ts:578-598` | Modify | Include `rowNumber` in error entries |
| `packages/plugin-import-export/src/import/batchProcessor.ts:613-720` | Modify | Merge `parseErrors`, use `totalRows`, include `rowNumber` in result errors |
| `packages/plugin-import-export/src/import/getCreateImportCollectionTask.ts:109-118` | Modify | Use `e.rowNumber` in `issueDetails` |
| `packages/plugin-import-export/src/import/getImportCollection.ts:177-186` | Modify | Use `e.rowNumber` in `issueDetails` |
| `test/plugin-import-export/int.spec.ts` | Modify | Add test for per-row error handling with correct row numbers |

---

### Task 1: Extend `ImportResult` Type with `rowNumber`

**Files:**
- Modify: `packages/plugin-import-export/src/types.ts:31-40`

- [ ] **Step 1: Add `rowNumber` field to `ImportResult.errors`**

In `packages/plugin-import-export/src/types.ts`, change the `ImportResult` type (lines 31-40):

```typescript
// BEFORE:
export type ImportResult = {
  errors: Array<{
    doc: Record<string, unknown>
    error: string
    index: number
  }>
  imported: number
  total: number
  updated: number
}

// AFTER:
export type ImportResult = {
  errors: Array<{
    doc: Record<string, unknown>
    error: string
    index: number
    /** 1-indexed physical line number in the source file (CSV: header=line 1, data starts at line 2) */
    rowNumber: number
  }>
  imported: number
  total: number
  updated: number
}
```

- [ ] **Step 2: Verify TypeScript compiles**

Run: `cd packages/plugin-import-export && npx tsc --noEmit --project tsconfig.json 2>&1 | head -30`
Expected: Compilation errors in `batchProcessor.ts`, `getCreateImportCollectionTask.ts`, `getImportCollection.ts` — these are the files we'll fix in the next tasks.

- [ ] **Step 3: Commit**

```bash
git add packages/plugin-import-export/src/types.ts
git commit -m "feat(plugin-import-export): add rowNumber to ImportResult errors type"
```

---

### Task 2: Fix `createImport.ts` — Per-Row Unflatten + Index Tracking

**Files:**
- Modify: `packages/plugin-import-export/src/import/createImport.ts:1-12` (imports)
- Modify: `packages/plugin-import-export/src/import/createImport.ts:133-165` (CSV parsing block)
- Modify: `packages/plugin-import-export/src/import/createImport.ts:166-181` (JSON parsing block)
- Modify: `packages/plugin-import-export/src/import/createImport.ts:218-250` (batch processor call + return)

- [ ] **Step 1: Add `extractErrorMessage` import**

At the top of `createImport.ts`, add the import for `extractErrorMessage`:

```typescript
// Add after the existing imports (around line 12):
import { extractErrorMessage } from '../utilities/useBatchProcessor.js'
```

- [ ] **Step 2: Replace the CSV parsing block with per-row try-catch**

Replace lines 133-165 (the CSV parsing section from `let originalDocs` through the debug log after `.filter()`) with:

```typescript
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
```

- [ ] **Step 3: Replace the JSON parsing block with per-row try-catch**

Replace lines 166-181 (the `else` block for JSON parsing) with:

```typescript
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
```

- [ ] **Step 4: Update the batch processor call to pass new fields**

Replace the batch processor creation and call (lines ~218-238) with:

```typescript
  // Create batch processor
  const processor = createImportBatchProcessor({
    batchSize,
    defaultVersionStatus,
  })

  const totalBatches = documents.length > 0 ? Math.ceil(documents.length / batchSize) : 1
  // Total rows = original file row count (including rows that failed parsing)
  const totalRows = format === 'csv' ? (originalDocs?.length ?? 0) : (originalDocs?.length ?? 0)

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
```

- [ ] **Step 5: Verify TypeScript compiles**

Run: `cd packages/plugin-import-export && npx tsc --noEmit --project tsconfig.json 2>&1 | head -30`
Expected: Errors in `batchProcessor.ts` because `parseErrors`, `rowNumbers`, `totalRows` don't exist yet on `ImportProcessOptions`. That's expected — Task 3 fixes this.

- [ ] **Step 6: Commit**

```bash
git add packages/plugin-import-export/src/import/createImport.ts
git commit -m "feat(plugin-import-export): per-row unflatten with error tracking in createImport"
```

---

### Task 3: Update `batchProcessor.ts` — Accept Parse Errors + Correct Row Numbers

**Files:**
- Modify: `packages/plugin-import-export/src/import/batchProcessor.ts:49-67` (`ImportProcessOptions`)
- Modify: `packages/plugin-import-export/src/import/batchProcessor.ts:131-140` (`ProcessImportBatchOptions`)
- Modify: `packages/plugin-import-export/src/import/batchProcessor.ts:153-196` (`processImportBatch` function signature + row number calc)
- Modify: `packages/plugin-import-export/src/import/batchProcessor.ts:578-598` (error creation in catch block)
- Modify: `packages/plugin-import-export/src/import/batchProcessor.ts:613-720` (`processImport` function)

- [ ] **Step 1: Extend `ImportProcessOptions` with new fields**

In `batchProcessor.ts`, add three new fields to `ImportProcessOptions` (after line 66, before the closing `}`):

```typescript
export interface ImportProcessOptions {
  collectionSlug: string
  docs: Record<string, unknown>[]
  /** Export format — passed through to hook args */
  format?: 'csv' | 'json'
  /** Lifecycle hooks for this import operation */
  hooks?: {
    after?: ImportAfterHook
    before?: ImportBeforeHook
  }
  importMode: ImportMode
  matchField?: string
  /** Raw parsed rows before unflattening — used as originalData in hooks */
  originalDocs?: Record<string, unknown>[]
  /** Parse-phase errors (rows that failed unflatten/transform) */
  parseErrors?: ImportResult['errors']
  req: PayloadRequest
  /** Pre-computed row numbers for each document (parallel to `docs`) */
  rowNumbers?: number[]
  /** Total number of batches (pre-computed for hook args) */
  totalBatches?: number
  /** Total row count from the source file (including parse-error rows) */
  totalRows?: number
  user?: TypedUser
}
```

- [ ] **Step 2: Extend `ProcessImportBatchOptions` with `rowNumbers`**

Add `rowNumbers` to the `ProcessImportBatchOptions` type (around line 131):

```typescript
type ProcessImportBatchOptions = {
  batch: Record<string, unknown>[]
  batchIndex: number
  collectionSlug: string
  importMode: ImportMode
  matchField: string | undefined
  options: { batchSize: number; defaultVersionStatus: 'draft' | 'published' }
  req: PayloadRequest
  /** Pre-computed row numbers for documents in this batch */
  rowNumbers?: number[]
  user?: TypedUser
}
```

- [ ] **Step 3: Update row number calculation in `processImportBatch`**

In the `processImportBatch` function, replace the row number calculation (lines 189-196):

```typescript
// BEFORE:
  const startingRowNumber = batchIndex * options.batchSize

  for (let i = 0; i < batch.length; i++) {
    const document = batch[i]
    if (!document) {
      continue
    }
    const rowNumber = startingRowNumber + i + 1

// AFTER:
  const batchStart = batchIndex * options.batchSize

  for (let i = 0; i < batch.length; i++) {
    const document = batch[i]
    if (!document) {
      continue
    }
    // Use pre-computed row number if available, fall back to legacy calculation
    const rowNumber = rowNumbers?.[batchStart + i] ?? (batchStart + i + 1)
```

Also update the function signature to destructure `rowNumbers`:

```typescript
async function processImportBatch({
  batch,
  batchIndex,
  collectionSlug,
  importMode,
  matchField,
  options,
  req: reqFromArgs,
  rowNumbers,
  user,
}: ProcessImportBatchOptions): Promise<ImportBatchResult> {
```

- [ ] **Step 4: Add `rowNumber` to error entries in the catch block**

In the catch block of `processImportBatch` (around line 578-598), the `ImportError` already has a `rowNumber` field. No change needed to the `ImportError` object itself. But when pushing to `result.errors` in `processImport` (line 692-698), we need to include `rowNumber`. Update that section:

```typescript
// BEFORE (line 692-698):
      for (const error of batchResult.failed) {
        result.errors.push({
          doc: error.documentData,
          error: error.error,
          index: error.rowNumber - 1, // Convert back to 0-indexed
        })
      }

// AFTER:
      for (const error of batchResult.failed) {
        result.errors.push({
          doc: error.documentData,
          error: error.error,
          index: error.rowNumber - 1,
          rowNumber: error.rowNumber,
        })
      }
```

- [ ] **Step 5: Update `processImport` to merge parse errors and use `totalRows`**

In the `processImport` function, update the destructuring and result handling:

```typescript
  const processImport = async (processOptions: ImportProcessOptions): Promise<ImportResult> => {
    const {
      collectionSlug,
      docs: documents,
      format = 'csv',
      hooks,
      importMode,
      matchField,
      originalDocs: originalDocs,
      parseErrors,
      req,
      rowNumbers,
      totalBatches: totalBatchesFromOptions,
      totalRows,
      user,
    } = processOptions
```

Then, update `result.total` to use `totalRows`:

```typescript
// BEFORE (line 629-634):
    const result: ImportResult = {
      errors: [],
      imported: 0,
      total: documents.length,
      updated: 0,
    }

// AFTER:
    const result: ImportResult = {
      errors: [],
      imported: 0,
      total: totalRows ?? documents.length,
      updated: 0,
    }
```

- [ ] **Step 6: Pass `rowNumbers` to `processImportBatch` call**

In the `processImportBatch` call (around line 660-669), add `rowNumbers`:

```typescript
      const batchResult = await processImportBatch({
        batch: batchToProcess,
        batchIndex: i,
        collectionSlug,
        importMode,
        matchField,
        options: processorOptions,
        req,
        rowNumbers,
        user,
      })
```

- [ ] **Step 7: Merge parse errors into result at end of `processImport`**

Just before `return result` (line 719), add:

```typescript
    // Merge parse-phase errors (rows that failed during unflatten/transform)
    if (parseErrors && parseErrors.length > 0) {
      for (const parseError of parseErrors) {
        result.errors.push(parseError)
      }
      // Sort errors by rowNumber for consistent ordering
      result.errors.sort((a, b) => a.rowNumber - b.rowNumber)
    }
```

- [ ] **Step 8: Also add `rowNumber` to the `batchHookResult` errors**

In the `hooks?.after` block (around line 700-707), update `batchHookResult`:

```typescript
// BEFORE:
      if (hooks?.after) {
        const batchHookResult: ImportResult = {
          errors:
            batchResult.failed.length > 0 ? result.errors.slice(-batchResult.failed.length) : [],
          imported: batchImported,
          total: batchToProcess.length,
          updated: batchUpdated,
        }

// AFTER:
      if (hooks?.after) {
        const batchHookErrors =
          batchResult.failed.length > 0
            ? batchResult.failed.map((e) => ({
                doc: e.documentData,
                error: e.error,
                index: e.rowNumber - 1,
                rowNumber: e.rowNumber,
              }))
            : []
        const batchHookResult: ImportResult = {
          errors: batchHookErrors,
          imported: batchImported,
          total: batchToProcess.length,
          updated: batchUpdated,
        }
```

- [ ] **Step 9: Verify TypeScript compiles**

Run: `cd packages/plugin-import-export && npx tsc --noEmit --project tsconfig.json 2>&1 | head -30`
Expected: Errors only in `getCreateImportCollectionTask.ts` and `getImportCollection.ts` (the `rowNumber` field is now required but not yet provided in those files).

- [ ] **Step 10: Commit**

```bash
git add packages/plugin-import-export/src/import/batchProcessor.ts
git commit -m "feat(plugin-import-export): batch processor accepts parse errors and tracks row numbers"
```

---

### Task 4: Update Result Summary in Task and Collection

**Files:**
- Modify: `packages/plugin-import-export/src/import/getCreateImportCollectionTask.ts:109-118`
- Modify: `packages/plugin-import-export/src/import/getImportCollection.ts:177-186`

- [ ] **Step 1: Update `issueDetails` in `getCreateImportCollectionTask.ts`**

In `getCreateImportCollectionTask.ts`, the `issueDetails` mapping (around line 109-118) currently uses `e.index + 1` for the row. Change it to use `e.rowNumber`:

```typescript
// BEFORE (line 109-118):
          summary: {
            imported: result.imported,
            issueDetails:
              result.errors.length > 0
                ? result.errors.map((e) => ({
                    data: e.doc,
                    error: e.error,
                    row: e.index + 1,
                  }))
                : undefined,
            issues: result.errors.length,
            total: result.total,
            updated: result.updated,
          },

// AFTER:
          summary: {
            imported: result.imported,
            issueDetails:
              result.errors.length > 0
                ? result.errors.map((e) => ({
                    data: e.doc,
                    error: e.error,
                    row: e.rowNumber,
                  }))
                : undefined,
            issues: result.errors.length,
            total: result.total,
            updated: result.updated,
          },
```

- [ ] **Step 2: Update `issueDetails` in `getImportCollection.ts`**

In `getImportCollection.ts`, the synchronous import path has the same mapping (around line 177-186). Change `e.index + 1` to `e.rowNumber`:

```typescript
// BEFORE (line 177-186):
      const summary = {
        imported: result.imported,
        issueDetails:
          result.errors.length > 0
            ? result.errors.map((e) => ({
                data: e.doc,
                error: e.error,
                row: e.index + 1,
              }))
            : undefined,
        issues: result.errors.length,
        total: result.total,
        updated: result.updated,
      }

// AFTER:
      const summary = {
        imported: result.imported,
        issueDetails:
          result.errors.length > 0
            ? result.errors.map((e) => ({
                data: e.doc,
                error: e.error,
                row: e.rowNumber,
              }))
            : undefined,
        issues: result.errors.length,
        total: result.total,
        updated: result.updated,
      }
```

- [ ] **Step 3: Verify TypeScript compiles cleanly**

Run: `cd packages/plugin-import-export && npx tsc --noEmit --project tsconfig.json 2>&1 | head -10`
Expected: No errors (or only pre-existing unrelated warnings).

- [ ] **Step 4: Commit**

```bash
git add packages/plugin-import-export/src/import/getCreateImportCollectionTask.ts packages/plugin-import-export/src/import/getImportCollection.ts
git commit -m "feat(plugin-import-export): use rowNumber in issueDetails summary"
```

---

### Task 5: Add Integration Test — Per-Row Error Handling with Row Numbers

**Files:**
- Modify: `test/plugin-import-export/int.spec.ts` (add test within existing describe block)

This test uses the `CustomIdPages` collection (text custom ID). It creates a pre-existing document, then imports a CSV with 3 rows where the middle row has a duplicate ID that causes a creation error. The test verifies that valid rows are created and the bad row is reported with the correct CSV row number.

- [ ] **Step 1: Locate the correct describe block**

Find the `describe('error handling')` block in `test/plugin-import-export/int.spec.ts` (around line 4040). The new test goes inside this describe block, after the existing "should report row numbers in errors correctly" test (after line ~4849).

- [ ] **Step 2: Add the test**

Add this test after the "should report row numbers in errors correctly" test:

```typescript
      it('should import valid rows and report bad rows with original CSV row numbers', async () => {
        const timestamp = Date.now()
        const existingId = `per-row-existing-${timestamp}`

        // Pre-create a document so the duplicate ID in row 2 causes a creation error
        await payload.create({
          collection: 'custom-id-pages',
          data: {
            id: existingId,
            title: 'Pre-existing for per-row test',
          },
        })

        // CSV: 3 data rows
        // Row 1 (CSV line 2): valid - new ID
        // Row 2 (CSV line 3): invalid - duplicate ID (already exists)
        // Row 3 (CSV line 4): valid - new ID
        const csvContent =
          'id,title\n' +
          `"per-row-valid-1-${timestamp}","Valid Row 1"\n` +
          `"${existingId}","Duplicate ID Row"\n` +
          `"per-row-valid-2-${timestamp}","Valid Row 2"`

        const csvBuffer = Buffer.from(csvContent)

        let importDoc = await payload.create({
          collection: 'imports',
          user,
          data: {
            collectionSlug: 'custom-id-pages',
            importMode: 'create',
          },
          file: {
            data: csvBuffer,
            mimetype: 'text/csv',
            name: 'per-row-error-test.csv',
            size: csvBuffer.length,
          },
        })

        await payload.jobs.run()

        importDoc = await payload.findByID({
          collection: 'imports',
          id: importDoc.id,
        })

        // Verify partial status: 2 imported, 1 error
        expect(importDoc.status).toBe('partial')
        expect(importDoc.summary?.imported).toBe(2)
        expect(importDoc.summary?.issues).toBe(1)
        expect(importDoc.summary?.total).toBe(3)

        // Verify error has correct CSV row number (line 3 = header + 2nd data row)
        if (importDoc.summary?.issueDetails && Array.isArray(importDoc.summary.issueDetails)) {
          const issues = importDoc.summary.issueDetails as Array<{
            data: Record<string, unknown>
            error: string
            row: number
          }>
          expect(issues).toHaveLength(1)
          expect(issues[0]?.row).toBe(3)
          expect(issues[0]?.data?.id).toBe(existingId)
        }

        // Verify valid rows were actually created in the database
        const validRow1 = await payload.find({
          collection: 'custom-id-pages',
          overrideAccess: true,
          where: {
            id: { equals: `per-row-valid-1-${timestamp}` },
          },
        })
        const validRow2 = await payload.find({
          collection: 'custom-id-pages',
          overrideAccess: true,
          where: {
            id: { equals: `per-row-valid-2-${timestamp}` },
          },
        })

        expect(validRow1.docs).toHaveLength(1)
        expect(validRow1.docs[0]?.title).toBe('Valid Row 1')

        expect(validRow2.docs).toHaveLength(1)
        expect(validRow2.docs[0]?.title).toBe('Valid Row 2')

        // Cleanup
        await payload.delete({
          collection: 'custom-id-pages',
          where: {
            id: {
              in: [
                existingId,
                `per-row-valid-1-${timestamp}`,
                `per-row-valid-2-${timestamp}`,
              ],
            },
          },
        })
      })
```

- [ ] **Step 3: Run the new test**

Run: `pnpm run test:int plugin-import-export`
Expected: The new test passes. Existing tests should also pass (backward compatibility preserved).

- [ ] **Step 4: Run the full plugin-import-export test suite**

Run: `pnpm run test:int plugin-import-export`
Expected: All tests pass, no regressions.

- [ ] **Step 5: Commit**

```bash
git add test/plugin-import-export/int.spec.ts
git commit -m "test(plugin-import-export): add per-row import error handling test"
```

---

### Task 6: Verify No Regressions

- [ ] **Step 1: Run plugin-import-export unit tests**

Run: `cd packages/plugin-import-export && pnpm vitest run`
Expected: All unit tests pass.

- [ ] **Step 2: Run full integration test suite for plugin-import-export**

Run: `pnpm run test:int plugin-import-export`
Expected: All tests pass.

- [ ] **Step 3: Final commit (if any fixups needed)**

```bash
git add -A
git commit -m "chore(plugin-import-export): fix up per-row import error handling"
```
