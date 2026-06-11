# Import Per-Row Error Handling Design

## Problem

When importing a CSV file via the import/export plugin, if one row has an invalid `id` type (e.g. wrong type for the collection's custom ID field), the entire import fails. Valid rows before and after the bad row are not created. The user expects:

1. Valid rows are written to the collection.
2. Invalid rows are skipped.
3. Results include the original CSV row number and error reason for each failed row.
4. Localized fields maintain the existing import format.

## Root Cause Analysis

Two issues in the current code:

### 1. Index misalignment in `createImport.ts`

After unflattening, a `.filter()` removes empty documents:

```typescript
documents = documents
  .map((doc) => unflattenObject({ ... }))
  .filter((doc) => doc && Object.keys(doc).length > 0)
```

This breaks the 1:1 mapping between `documents[i]` and `originalDocs[i]` (original CSV rows). When `batchProcessor` computes row numbers using `batchIndex * batchSize + i + 1`, the result is the position in the filtered array, not the original CSV row number.

### 2. No per-row error handling during unflatten

If `unflattenObject` throws on any row, the entire `.map()` fails and the import terminates before reaching the batch processor (which already has per-document try-catch).

## Design

### Scope

Minimal changes to 5 files. No architectural refactoring.

### Type Changes: `ImportResult`

Add `rowNumber` (1-indexed CSV/JSON physical line number) to the errors array:

```typescript
export type ImportResult = {
  errors: Array<{
    doc: Record<string, unknown>
    error: string
    index: number      // 0-indexed position in data array (kept for backward compatibility)
    rowNumber: number  // NEW: 1-indexed physical line number in source file
  }>
  imported: number
  total: number
  updated: number
}
```

For CSV: header is line 1, first data row is line 2. So `rowNumber = arrayIndex + 2`.
For JSON: first element is line 1. So `rowNumber = arrayIndex + 1`.

### File Changes

#### `src/import/createImport.ts`

- Replace `.map(unflatten).filter(nonEmpty)` with a per-row try-catch loop.
- Unflatten failures are recorded as parse errors with the original row index.
- Empty documents are filtered out, but original indices are preserved in a parallel array.
- Parse errors are passed to the batch processor via a new `parseErrors` parameter.

```typescript
// Pseudocode
const documents: Record<string, unknown>[] = []
const documentOriginalIndices: number[] = []
const parseErrors: ImportResult['errors'] = []

for (let i = 0; i < rawData.length; i++) {
  try {
    const unflattened = unflattenObject({ data: rawData[i], ... })
    if (unflattened && Object.keys(unflattened).length > 0) {
      documents.push(unflattened)
      documentOriginalIndices.push(i)
    }
  } catch (err) {
    parseErrors.push({
      doc: rawData[i] || {},
      error: extractErrorMessage(err),
      index: i,
      rowNumber: i + 2, // CSV: header=line 1, data starts at line 2
    })
  }
}
```

For JSON format, same pattern but `rowNumber = i + 1`.

#### `src/import/batchProcessor.ts`

- `ImportProcessOptions` gains an optional `parseErrors` field.
- `processImport()` merges parse errors into `result.errors` at the end.
- Row number calculation in `processImportBatch` uses the original index from `documentOriginalIndices` (passed alongside docs) to compute the correct CSV line number.

Specifically:
- `ImportProcessOptions` adds: `parseErrors?: ImportResult['errors']` and `documentOriginalIndices?: number[]`
- `processImportBatch` receives `documentOriginalIndices` and uses `documentOriginalIndices[batchStart + i]` to compute `rowNumber` instead of `startingRowNumber + i`
- `processImport()` appends `parseErrors` to `result.errors` after all batches are processed
- Error entries pushed to `result.errors` now include `rowNumber`

#### `src/import/getCreateImportCollectionTask.ts`

- `issueDetails` mapping uses `e.rowNumber` instead of `e.index + 1`:

```typescript
issueDetails: result.errors.map((e) => ({
  data: e.doc,
  error: e.error,
  row: e.rowNumber,
}))
```

#### `src/import/getImportCollection.ts`

- Same change as above for the synchronous import path.

### Localized Fields

No changes to localized field handling. The existing `extractMultiLocaleData` / `normalizeLocalizedFields` flow is untouched. The import format for localized fields (`title_en`, `title_es` columns) remains the same.

### Test

Add an integration test in `test/plugin-import-export/int.spec.ts` that:

1. Uses the `CustomIdPages` collection (text custom ID) or a suitable collection.
2. Creates a CSV with 3 rows:
   - Row 1 (CSV line 2): valid data, should be created.
   - Row 2 (CSV line 3): invalid `id` type/value that causes `payload.create()` to fail.
   - Row 3 (CSV line 4): valid data, should be created.
3. Asserts:
   - `result.imported === 2`
   - `result.errors.length === 1`
   - `result.errors[0].rowNumber === 3` (CSV line 3)
   - The two valid documents exist in the database.
   - `result.total === 3`
4. Cleans up created documents after the test.

## Non-Goals

- No changes to the export flow.
- No changes to the UI components.
- No architectural refactoring of the import pipeline.
- No changes to how localized fields are parsed or stored.
