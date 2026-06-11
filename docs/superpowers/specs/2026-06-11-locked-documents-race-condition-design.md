# Document Locking Race Condition Fix

## Problem

When two admins open the same collection document almost simultaneously, a TOCTOU (Time-of-Check-to-Time-of-Use) race condition in `handleFormStateLocking` allows both users to create lock records, resulting in neither seeing the other's lock prompt. Additionally, the globals update endpoint does not enforce document locks.

### Specific Issues

1. **TOCTOU race in `handleFormStateLocking.ts`**: When no active lock is found, the code deletes expired locks and creates a new one. If two requests arrive nearly simultaneously, both find no active lock, both create locks, resulting in two lock records for the same document.

2. **Globals endpoint missing `overrideLock` parsing**: `globals/endpoints/update.ts` does not parse `overrideLock` from query params. The operation passes `undefined` to `checkDocumentLockStatus`, which defaults to `true`, skipping lock enforcement for globals via REST API.

3. **Unconditional `setDocumentIsLocked(true)`**: `handleDocumentLocking` in `Edit/index.tsx` calls `setDocumentIsLocked(true)` before checking if `lockedState` is defined, causing inconsistent state when locking is unavailable.

4. **Missing 423 error message**: The Form component's `errorMessages.ts` has no mapping for HTTP 423 (Locked), so users see a generic error toast instead of a clear lock-related message.

## Design

### Section 1: `handleFormStateLocking.ts` Race Condition Fix

**File**: `packages/ui/src/utilities/handleFormStateLocking.ts`

**Strategy**: After creating a lock, perform a verification query to detect if another user's lock was created concurrently. Keep the earliest lock (winner) and delete the rest (losers). The losing request returns the winner's lock info so the client can show the DocumentLocked modal.

**Modified else branch logic**:

1. Delete expired locks (same as current)
2. Create a new lock for the current user, capturing the created record's ID
3. Verification step: query all active locks for this document, sorted by `updatedAt` ascending
4. If more than one active lock exists:
   - The lock with the earliest `updatedAt` is the winner
   - If the current user's lock is NOT the earliest: delete the current user's lock, return the winner's info (`{ isLocked: true, user: winner.user, lastEditedAt: winner.updatedAt }`)
   - If the current user's lock IS the earliest: delete all other locks, return current user's info
5. If only one lock exists (no race): return current user's info (same as current behavior)

**Same user refresh**: The `find` query in the if-branch finds the current user's existing lock, enters the `updateOne` renewal path. No new lock is created.

**`lockDocuments: false`**: The caller (`buildFormState`) does not pass `returnLockStatus: true` when locking is disabled, so `handleFormStateLocking` is never called. No changes needed.

### Section 2: Backend Validation + Admin 423 Error Handling

#### 2.1 Globals endpoint fix

**File**: `packages/payload/src/globals/endpoints/update.ts`

Add `overrideLock` parsing from `searchParams` and pass it to `updateOperation`:

```typescript
const overrideLockParam = searchParams.get('overrideLock')
const overrideLock = overrideLockParam === 'true'

const result = await updateOperation({
  // ...existing params
  overrideLock: overrideLock ?? false,
})
```

This aligns with the collection endpoints pattern (`overrideLock ?? false`).

#### 2.2 Admin 423 error message

**File**: `packages/ui/src/forms/Form/errorMessages.ts`

Add HTTP 423 mapping:

```typescript
export const errorMessages = {
  413: 'Your request was too large to submit successfully.',
  423: 'This document is locked by another user and cannot be modified.',
}
```

#### 2.3 Collection endpoints (no changes needed)

All collection REST endpoints (`updateByID`, `deleteByID`, `delete`, `update`) already pass `overrideLock: overrideLock ?? false`, enforcing locks by default.

### Section 3: Admin UI `Edit/index.tsx` Lock State Management

**File**: `packages/ui/src/views/Edit/index.tsx`

#### 3.1 Fix `handleDocumentLocking` unconditional `setDocumentIsLocked(true)`

Move `setDocumentIsLocked(true)` inside the `if (lockedState && lockedState.user)` guard. Add early return when `lockedState` is undefined or has no user.

```typescript
const handleDocumentLocking = useCallback(
  (lockedState: LockedState) => {
    if (!lockedState || !lockedState.user) {
      return
    }

    setDocumentIsLocked(true)
    // ...rest of existing logic unchanged
  },
  [documentLockState, setCurrentEditor, setDocumentIsLocked, setLastUpdateTime, user?.id],
)
```

#### 3.2 `onSave` lock state (no changes needed)

The current behavior of `setDocumentIsLocked(false)` followed by re-locking on next `onChange` is correct. The lock is released after save and re-acquired if the user continues editing. No visible flicker since `shouldShowDocumentLockedModal` requires `currentEditor.id !== user.id`.

#### 3.3 Existing mechanisms (no changes needed)

- `DocumentLocked` modal: 7 conditions correctly control display
- `DocumentTakeOver` modal: correctly shows when lock is stolen
- Form `disabled` state: `isReadOnlyForIncomingUser` correctly controls read-only
- `handleLeaveConfirm`: correctly releases lock on navigation
- List view lock icons: correctly display and prevent selection

### Section 4: Tests

#### 4.1 Integration tests (`test/locked-documents/int.spec.ts`)

**Concurrent lock race condition**:
- `should only keep one lock when two users create locks simultaneously`: Simulate two users calling `handleFormStateLocking` nearly simultaneously. Verify only one active lock record remains. Verify the loser receives the winner's user info.
- `should reject save with 423 when document is locked by another user (collection)`: User 1 creates lock, user 2 calls `updateByID` with `overrideLock: false`. Verify `Locked` error thrown.
- `should reject delete with 423 when document is locked by another user (collection)`: User 1 creates lock, user 2 calls `deleteByID` with `overrideLock: false`. Verify `Locked` error thrown.
- `should reject global update with 423 when locked by another user`: User 1 creates lock on global, user 2 calls global update with `overrideLock: false`. Verify `Locked` error thrown. Validates the globals endpoint fix.

**Same user lock renewal**:
- `should renew existing lock when same user opens document again`: User 1 creates lock, waits, then calls `handleFormStateLocking` with `updateLastEdited: true`. Verify lock `updatedAt` is updated. Verify no new lock record created.
- `should not create duplicate lock for same user`: User 1 creates lock, then calls `handleFormStateLocking` again. Verify only one lock record exists.

**`lockDocuments: false`**:
- `should not create lock for collection with lockDocuments: false`: Call `handleFormStateLocking` for Pages collection (`lockDocuments: false`). Verify no lock record created.
- `should not enforce lock check for collection with lockDocuments: false`: Manually create a lock record, then update the document with `overrideLock: false`. Verify update succeeds (lock check skipped).

#### 4.2 E2E tests (`test/locked-documents/e2e.spec.ts`)

**Concurrent editing**:
- `should show locked modal for second user when both open simultaneously`: Browser 1 (user A) opens document and triggers onChange (creates lock). Browser 2 (user B) opens same document and triggers onChange. Verify browser 2 sees DocumentLocked modal. Verify browser 1 sees no modal.
- `should allow same user to refresh and extend lock`: Browser opens document, refreshes page. Verify lock still belongs to user. Verify lock expiry extended.
- `should not create lock for collection with lockDocuments: false`: Open a Pages collection document. Verify no lock record created. Verify second user can edit the same document.

#### 4.3 Test collection configurations

| Collection | `lockDocuments` | Purpose |
|-----------|----------------|---------|
| `Posts` | `{ duration: 180 }` | Main test collection |
| `Pages` | `false` | Test disabled locking |
| `Tests` | `{ duration: 5 }` | Fast expiry tests |
| `Menu` (global) | Default 300s | Global lock tests |

## Files Changed

| File | Change |
|------|--------|
| `packages/ui/src/utilities/handleFormStateLocking.ts` | Add post-create verification to resolve race condition |
| `packages/payload/src/globals/endpoints/update.ts` | Add `overrideLock` parsing |
| `packages/ui/src/forms/Form/errorMessages.ts` | Add 423 error message |
| `packages/ui/src/views/Edit/index.tsx` | Fix unconditional `setDocumentIsLocked(true)` |
| `test/locked-documents/int.spec.ts` | Add race condition, renewal, and disabled-locking tests |
| `test/locked-documents/e2e.spec.ts` | Add concurrent editing, refresh, and disabled-locking E2E tests |

## Non-Goals

- No distributed locking (Redis, etc.) - application-level fix is sufficient
- No `beforeunload` lock cleanup - existing `handleLeaveConfirm` covers in-app navigation; tab close relies on lock expiration
- No lock expiration timer in UI - current render-time check is adequate
- No changes to `checkDocumentLockStatus.ts` - backend enforcement logic is already correct
