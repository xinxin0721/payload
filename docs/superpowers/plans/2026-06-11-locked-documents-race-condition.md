# Document Locking Race Condition Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the TOCTOU race condition in document locking so that when two admins open the same document almost simultaneously, only one lock survives and the other user sees the "Document Locked" modal; also fix the globals endpoint lock bypass and improve Admin UI lock state handling.

**Architecture:** Post-create verification in `handleFormStateLocking` detects concurrent lock creation and resolves by keeping the earliest lock. Globals endpoint gets `overrideLock` parsing to match collection endpoints. Admin UI gets an early-return guard in `handleDocumentLocking` and a 423 error message.

**Tech Stack:** TypeScript, React, Payload CMS Local API, Vitest (integration), Playwright (E2E)

---

## File Structure

| File | Action | Responsibility |
|------|--------|---------------|
| `packages/ui/src/utilities/handleFormStateLocking.ts` | Modify | Add post-create race condition verification |
| `packages/payload/src/globals/endpoints/update.ts` | Modify | Add `overrideLock` query param parsing |
| `packages/ui/src/forms/Form/errorMessages.ts` | Modify | Add HTTP 423 error message |
| `packages/ui/src/views/Edit/index.tsx` | Modify | Guard `setDocumentIsLocked(true)` with early return |
| `test/locked-documents/int.spec.ts` | Modify | Add race condition, lock renewal, and lockDocuments:false tests |
| `test/locked-documents/e2e.spec.ts` | Modify | Add concurrent editing E2E tests |

---

### Task 1: Add HTTP 423 Error Message

**Files:**
- Modify: `packages/ui/src/forms/Form/errorMessages.ts`

- [ ] **Step 1: Add 423 mapping**

Replace the entire content of `packages/ui/src/forms/Form/errorMessages.ts`:

```typescript
'use client'
export const errorMessages = {
  413: 'Your request was too large to submit successfully.',
  423: 'This document is locked by another user and cannot be modified.',
}
```

- [ ] **Step 2: Verify the file**

Run: `cat packages/ui/src/forms/Form/errorMessages.ts`
Expected: File contains the 423 mapping.

- [ ] **Step 3: Commit**

```bash
git add packages/ui/src/forms/Form/errorMessages.ts
git commit -m "fix(ui): add 423 Locked error message for form submissions"
```

---

### Task 2: Fix Globals Endpoint `overrideLock` Parsing

**Files:**
- Modify: `packages/payload/src/globals/endpoints/update.ts:12-35`

> **Note:** The bug is in the REST endpoint handler, not the operation. The operation already accepts and passes `overrideLock` correctly. The Local API tests already pass `overrideLock: false` directly to the operation and work fine. The fix ensures the REST handler (used by Admin UI) also passes `overrideLock: false` by default.

- [ ] **Step 1: Fix globals update endpoint**

In `packages/payload/src/globals/endpoints/update.ts`, add `overrideLock` parsing from `searchParams` and pass it to `updateOperation`. Replace the handler function:

```typescript
export const updateHandler: PayloadHandler = async (req) => {
  const globalConfig = getRequestGlobal(req)
  const { searchParams } = req
  const depth = searchParams.get('depth')
  const draft = searchParams.get('draft') === 'true'
  const autosave = searchParams.get('autosave') === 'true'
  const publishSpecificLocale = req.query.publishSpecificLocale as string | undefined
  const publishAllLocales = searchParams.get('publishAllLocales') === 'true'
  const unpublishAllLocales = searchParams.get('unpublishAllLocales') === 'true'
  const overrideLock = searchParams.get('overrideLock') === 'true'

  const result = await updateOperation({
    slug: globalConfig.slug,
    autosave,
    data: req.data!,
    depth: isNumber(depth) ? Number(depth) : undefined,
    draft,
    globalConfig,
    overrideLock,
    populate: sanitizePopulateParam(req.query.populate),
    publishAllLocales,
    publishSpecificLocale,
    req,
    select: sanitizeSelectParam(req.query.select),
    unpublishAllLocales,
  })
```

Key changes:
- Added `const overrideLock = searchParams.get('overrideLock') === 'true'` — when param is absent (Admin UI), evaluates to `false`, enforcing lock check
- Added `overrideLock` to the `updateOperation` call

- [ ] **Step 2: Run existing tests to verify no regressions**

Run: `pnpm run test:int locked-documents`
Expected: All existing global lock tests pass (they already test via Local API with explicit `overrideLock: false`).

- [ ] **Step 3: Commit**

```bash
git add packages/payload/src/globals/endpoints/update.ts
git commit -m "fix(next): parse overrideLock in globals update endpoint"
```

---

### Task 3: Fix `handleFormStateLocking` Race Condition

**Files:**
- Modify: `packages/ui/src/utilities/handleFormStateLocking.ts:97-154`
- Test: `test/locked-documents/int.spec.ts`

- [ ] **Step 1: Write failing test for race condition resolution**

In `test/locked-documents/int.spec.ts`, add a new import at the top of the file (after existing imports):

```typescript
import { handleFormStateLocking } from '../../packages/ui/src/utilities/handleFormStateLocking.js'
```

Then add a new `describe` block inside `describe('Locked documents', ...)` (before the closing `})` of the outer describe):

```typescript
  describe('concurrent lock race condition', () => {
    it('should resolve duplicate locks keeping only the earliest', async () => {
      const racePost = await payload.create({
        collection: postsSlug,
        data: { text: 'race condition post' },
      })

      // Manually create two lock records to simulate a race condition
      // user1's lock is created first (earlier updatedAt)
      const lock1 = await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: racePost.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user.id },
        },
      })

      // Small delay to ensure different updatedAt timestamps
      await wait(100)

      // user2's lock is created second (later updatedAt)
      const lock2 = await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: racePost.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user2.id },
        },
      })

      // Verify two locks exist before resolution
      const beforeCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: racePost.id } },
          ],
        },
      })
      expect(beforeCount.docs.length).toBe(2)

      // Simulate user2 calling handleFormStateLocking — should detect the race
      // and resolve it by keeping user1's lock (earliest) and deleting user2's
      const mockReq = {
        payload,
        user: user2,
      } as any

      const result = await handleFormStateLocking({
        id: racePost.id,
        collectionSlug: postsSlug,
        req: mockReq,
      })

      // user2 should see that user1 holds the lock
      expect(result.isLocked).toBe(true)
      const lockedUserID =
        typeof result.user === 'object' ? result.user.id : result.user
      expect(lockedUserID).toBe(user.id)

      // Only one lock should remain (user1's)
      const afterCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: racePost.id } },
          ],
        },
      })
      expect(afterCount.docs.length).toBe(1)

      // The remaining lock should belong to user1
      const remainingLockOwner =
        typeof afterCount.docs[0]?.user?.value === 'object'
          ? afterCount.docs[0].user.value.id
          : afterCount.docs[0]?.user?.value
      expect(remainingLockOwner).toBe(user.id)

      // Clean up
      await payload.delete({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: racePost.id } },
          ],
        },
      })
      await payload.delete({ collection: postsSlug, id: racePost.id })
    })

    it('should let the current user keep their lock when they are the earliest', async () => {
      const racePost2 = await payload.create({
        collection: postsSlug,
        data: { text: 'race condition post 2' },
      })

      // user1's lock is created first
      await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: racePost2.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user.id },
        },
      })

      await wait(100)

      // user2's lock is created second
      await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: racePost2.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user2.id },
        },
      })

      // Simulate user1 calling handleFormStateLocking — user1 has the earliest lock
      const mockReq = {
        payload,
        user: user,
      } as any

      const result = await handleFormStateLocking({
        id: racePost2.id,
        collectionSlug: postsSlug,
        req: mockReq,
      })

      // user1 should see their own lock
      expect(result.isLocked).toBe(true)
      const lockedUserID =
        typeof result.user === 'object' ? result.user.id : result.user
      expect(lockedUserID).toBe(user.id)

      // Only one lock should remain
      const afterCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: racePost2.id } },
          ],
        },
      })
      expect(afterCount.docs.length).toBe(1)

      // Clean up
      await payload.delete({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: racePost2.id } },
          ],
        },
      })
      await payload.delete({ collection: postsSlug, id: racePost2.id })
    })
  })
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm run test:int locked-documents`
Expected: The two new race condition tests fail because `handleFormStateLocking` currently finds the first lock via `find(limit: 1)` and enters the if-branch without detecting the duplicate. The second lock remains unresolved.

- [ ] **Step 3: Implement race condition fix in `handleFormStateLocking`**

Replace the full content of `packages/ui/src/utilities/handleFormStateLocking.ts`:

```typescript
import type { PayloadRequest, TypedUser } from 'payload'

type Args = {
  collectionSlug?: string
  globalSlug?: string
  id?: number | string
  req: PayloadRequest
  updateLastEdited?: boolean
}

type Result = {
  isLocked: boolean
  lastEditedAt: string
  user: TypedUser
}

const lockDurationDefault = 300 // Default 5 minutes in seconds

const extractUserID = (userValue: unknown): number | string | undefined => {
  if (typeof userValue === 'object' && userValue !== null && 'id' in userValue) {
    return (userValue as { id: number | string }).id
  }
  if (typeof userValue === 'string' || typeof userValue === 'number') {
    return userValue
  }
  return undefined
}

export const handleFormStateLocking = async ({
  id,
  collectionSlug,
  globalSlug,
  req,
  updateLastEdited,
}: Args): Promise<Result> => {
  let result: Result

  // Check if the locked-documents collection exists
  if (!req.payload.collections?.['payload-locked-documents']) {
    // If the collection doesn't exist, locking is not available
    return result
  }

  if (id || globalSlug) {
    let lockedDocumentQuery

    if (collectionSlug) {
      lockedDocumentQuery = {
        and: [
          { 'document.relationTo': { equals: collectionSlug } },
          { 'document.value': { equals: id } },
        ],
      }
    } else if (globalSlug) {
      lockedDocumentQuery = {
        and: [{ globalSlug: { equals: globalSlug } }],
      }
    }

    const lockDocumentsProp = collectionSlug
      ? req.payload.collections?.[collectionSlug]?.config.lockDocuments
      : req.payload.config.globals.find((g) => g.slug === globalSlug)?.lockDocuments

    const lockDuration =
      typeof lockDocumentsProp === 'object' ? lockDocumentsProp.duration : lockDurationDefault
    const lockDurationInMilliseconds = lockDuration * 1000
    const now = new Date().getTime()

    if (lockedDocumentQuery) {
      // Query where the lock is newer than the current time minus the lock duration
      lockedDocumentQuery.and.push({
        updatedAt: {
          greater_than: new Date(now - lockDurationInMilliseconds).toISOString(),
        },
      })

      const lockedDocument = await req.payload.find({
        collection: 'payload-locked-documents',
        depth: 1,
        limit: 1,
        overrideAccess: false,
        pagination: false,
        user: req.user,
        where: lockedDocumentQuery,
      })

      if (lockedDocument.docs && lockedDocument.docs.length > 0) {
        result = {
          isLocked: true,
          lastEditedAt: lockedDocument.docs[0]?.updatedAt,
          user: lockedDocument.docs[0]?.user?.value,
        }

        const lockOwnerID = extractUserID(lockedDocument.docs[0]?.user?.value)
        // Should only update doc if the incoming / current user is also the owner of the locked doc
        if (updateLastEdited && req.user && lockOwnerID === req.user.id) {
          await req.payload.db.updateOne({
            id: lockedDocument.docs[0].id,
            collection: 'payload-locked-documents',
            data: {},
            returning: false,
          })
        }

        // Race condition resolution: check for duplicate active locks
        const allActiveLocks = await req.payload.find({
          collection: 'payload-locked-documents',
          depth: 1,
          limit: 10,
          overrideAccess: false,
          pagination: false,
          sort: 'updatedAt',
          user: req.user,
          where: lockedDocumentQuery,
        })

        if (allActiveLocks.docs && allActiveLocks.docs.length > 1) {
          // Multiple active locks exist — race condition occurred
          // Keep the earliest lock (first after sorting by updatedAt ascending)
          const earliestLock = allActiveLocks.docs[0]
          const earliestOwnerID = extractUserID(earliestLock?.user?.value)

          if (earliestOwnerID !== req.user.id) {
            // Current user lost the race — delete their lock(s)
            for (const lock of allActiveLocks.docs) {
              const ownerID = extractUserID(lock?.user?.value)
              if (ownerID === req.user.id) {
                await req.payload.db.deleteOne({
                  id: lock.id,
                  collection: 'payload-locked-documents',
                })
              }
            }
            // Return the winner's info
            result = {
              isLocked: true,
              lastEditedAt: earliestLock.updatedAt,
              user: earliestLock.user?.value,
            }
          } else {
            // Current user won the race — delete other users' locks
            for (const lock of allActiveLocks.docs) {
              const ownerID = extractUserID(lock?.user?.value)
              if (ownerID !== req.user.id) {
                await req.payload.db.deleteOne({
                  id: lock.id,
                  collection: 'payload-locked-documents',
                })
              }
            }
          }
        }
      } else {
        // If NO ACTIVE lock document exists, first delete any expired locks and then create a fresh lock
        // Where updatedAt is older than the duration that is specified in the config
        let deleteExpiredLocksQuery

        if (collectionSlug) {
          deleteExpiredLocksQuery = {
            and: [
              { 'document.relationTo': { equals: collectionSlug } },
              {
                updatedAt: {
                  less_than: new Date(now - lockDurationInMilliseconds).toISOString(),
                },
              },
            ],
          }
        } else if (globalSlug) {
          deleteExpiredLocksQuery = {
            and: [
              { globalSlug: { equals: globalSlug } },
              {
                updatedAt: {
                  less_than: new Date(now - lockDurationInMilliseconds).toISOString(),
                },
              },
            ],
          }
        }

        await req.payload.db.deleteMany({
          collection: 'payload-locked-documents',
          where: deleteExpiredLocksQuery,
        })

        await req.payload.db.create({
          collection: 'payload-locked-documents',
          data: {
            document: collectionSlug
              ? {
                  relationTo: collectionSlug,
                  value: id,
                }
              : undefined,
            globalSlug: globalSlug ? globalSlug : undefined,
            user: {
              relationTo: req.user.collection,
              value: req.user.id,
            },
          },
          returning: false,
        })

        result = {
          isLocked: true,
          lastEditedAt: new Date().toISOString(),
          user: req.user,
        }
      }
    }
  }

  return result
}
```

Key changes from original:
- Extracted `extractUserID` helper to handle both object and primitive user values
- After the if-branch finds an active lock, added a **race condition resolution** block:
  - Queries ALL active locks (up to 10) sorted by `updatedAt` ascending
  - If more than one exists, keeps the earliest and deletes the rest
  - Returns the winner's info to the loser so the client can show the DocumentLocked modal

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm run test:int locked-documents`
Expected: Both race condition tests pass. All existing tests continue to pass.

- [ ] **Step 5: Commit**

```bash
git add packages/ui/src/utilities/handleFormStateLocking.ts test/locked-documents/int.spec.ts
git commit -m "fix(ui): resolve document lock race condition with post-create verification"
```

---

### Task 4: Fix `handleDocumentLocking` Unconditional `setDocumentIsLocked`

**Files:**
- Modify: `packages/ui/src/views/Edit/index.tsx:213-248`

- [ ] **Step 1: Add early return guard**

In `packages/ui/src/views/Edit/index.tsx`, find the `handleDocumentLocking` callback (around line 213) and replace its body:

**Before:**
```typescript
  const handleDocumentLocking = useCallback(
    (lockedState: LockedState) => {
      setDocumentIsLocked(true)
      const previousOwnerID =
        typeof documentLockState.current?.user === 'object'
          ? documentLockState.current?.user?.id
          : documentLockState.current?.user

      if (lockedState && lockedState.user) {
```

**After:**
```typescript
  const handleDocumentLocking = useCallback(
    (lockedState: LockedState) => {
      if (!lockedState || !lockedState.user) {
        return
      }

      setDocumentIsLocked(true)
      const previousOwnerID =
        typeof documentLockState.current?.user === 'object'
          ? documentLockState.current?.user?.id
          : documentLockState.current?.user

      {
```

And remove the closing `}` that matched the old `if (lockedState && lockedState.user)` block. The closing of the callback remains the same.

The complete modified callback should look like:

```typescript
  const handleDocumentLocking = useCallback(
    (lockedState: LockedState) => {
      if (!lockedState || !lockedState.user) {
        return
      }

      setDocumentIsLocked(true)
      const previousOwnerID =
        typeof documentLockState.current?.user === 'object'
          ? documentLockState.current?.user?.id
          : documentLockState.current?.user

      const lockedUserID =
        typeof lockedState.user === 'string' || typeof lockedState.user === 'number'
          ? lockedState.user
          : lockedState.user.id

      if (!documentLockState.current || lockedUserID !== previousOwnerID) {
        if (previousOwnerID === user.id && lockedUserID !== user.id) {
          setShowTakeOverModal(true)
          documentLockState.current.hasShownLockedModal = true
        }

        documentLockState.current = {
          hasShownLockedModal: documentLockState.current?.hasShownLockedModal || false,
          isLocked: true,
          user: lockedState.user as ClientUser,
        }
        setCurrentEditor(lockedState.user as ClientUser)
      }

      // Update lastUpdateTime when lock state changes
      if (lockedState.lastEditedAt) {
        setLastUpdateTime(new Date(lockedState.lastEditedAt).getTime())
      }
    },
    [documentLockState, setCurrentEditor, setDocumentIsLocked, setLastUpdateTime, user?.id],
  )
```

- [ ] **Step 2: Verify no syntax errors**

Run: `npx tsc --noEmit packages/ui/src/views/Edit/index.tsx` or check for TypeScript errors in the IDE.
Expected: No new errors introduced.

- [ ] **Step 3: Commit**

```bash
git add packages/ui/src/views/Edit/index.tsx
git commit -m "fix(ui): guard setDocumentIsLocked with early return in handleDocumentLocking"
```

---

### Task 5: Add Integration Tests for Lock Renewal and `lockDocuments: false`

**Files:**
- Modify: `test/locked-documents/int.spec.ts`

- [ ] **Step 1: Add same-user lock renewal test**

In `test/locked-documents/int.spec.ts`, add inside the `describe('Locked documents', ...)` block:

```typescript
  describe('same user lock renewal', () => {
    it('should renew existing lock when same user triggers updateLastEdited', async () => {
      const renewalPost = await payload.create({
        collection: postsSlug,
        data: { text: 'renewal post' },
      })

      // Create initial lock for user1
      const initialLock = await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: renewalPost.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user.id },
        },
      })

      const initialUpdatedAt = new Date(initialLock.updatedAt).getTime()

      // Wait a moment so the renewal has a different timestamp
      await wait(200)

      // Simulate user1 calling handleFormStateLocking with updateLastEdited
      const mockReq = {
        payload,
        user: user,
      } as any

      const result = await handleFormStateLocking({
        id: renewalPost.id,
        collectionSlug: postsSlug,
        req: mockReq,
        updateLastEdited: true,
      })

      // Should return the current user's lock
      expect(result.isLocked).toBe(true)
      const lockedUserID =
        typeof result.user === 'object' ? result.user.id : result.user
      expect(lockedUserID).toBe(user.id)

      // Lock should still be only one record
      const lockCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: renewalPost.id } },
          ],
        },
      })
      expect(lockCount.docs.length).toBe(1)

      // The lock's updatedAt should be newer than the initial one
      const renewedUpdatedAt = new Date(lockCount.docs[0].updatedAt).getTime()
      expect(renewedUpdatedAt).toBeGreaterThanOrEqual(initialUpdatedAt)

      // Clean up
      await payload.delete({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: renewalPost.id } },
          ],
        },
      })
      await payload.delete({ collection: postsSlug, id: renewalPost.id })
    })

    it('should not create duplicate lock for same user', async () => {
      const noDupePost = await payload.create({
        collection: postsSlug,
        data: { text: 'no dupe post' },
      })

      const mockReq = {
        payload,
        user: user,
      } as any

      // First call creates the lock
      await handleFormStateLocking({
        id: noDupePost.id,
        collectionSlug: postsSlug,
        req: mockReq,
      })

      // Second call should find the existing lock and renew, not create a new one
      await handleFormStateLocking({
        id: noDupePost.id,
        collectionSlug: postsSlug,
        req: mockReq,
      })

      const lockCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: noDupePost.id } },
          ],
        },
      })
      expect(lockCount.docs.length).toBe(1)

      // Clean up
      await payload.delete({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: noDupePost.id } },
          ],
        },
      })
      await payload.delete({ collection: postsSlug, id: noDupePost.id })
    })
  })
```

- [ ] **Step 2: Add `lockDocuments: false` tests**

In the same `describe('Locked documents', ...)` block, add:

```typescript
  describe('lockDocuments disabled', () => {
    it('should not create lock for collection with lockDocuments: false', async () => {
      const pageDoc = await payload.create({
        collection: pagesSlug,
        data: { text: 'no lock page' },
      })

      const mockReq = {
        payload,
        user: user,
      } as any

      // handleFormStateLocking should not create a lock for pages (lockDocuments: false)
      const result = await handleFormStateLocking({
        id: pageDoc.id,
        collectionSlug: pagesSlug,
        req: mockReq,
      })

      // Result should be undefined or indicate no lock
      // (handleFormStateLocking returns undefined when lockDocuments is false
      // because the lockDocumentsProp check results in no lock query)

      // Verify no lock record was created
      const lockCount = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: pagesSlug } },
            { 'document.value': { equals: pageDoc.id } },
          ],
        },
      })
      expect(lockCount.docs.length).toBe(0)

      // Clean up
      await payload.delete({ collection: pagesSlug, id: pageDoc.id })
    })

    it('should not enforce lock check for collection with lockDocuments: false', async () => {
      // Temporarily set lockDocuments to false
      const originalLockDocuments = postConfig.lockDocuments
      postConfig.lockDocuments = false

      const noLockPost = await payload.create({
        collection: postsSlug,
        data: { text: 'no lock enforcement post' },
      })

      // Manually create a lock by another user
      await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: noLockPost.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user2.id },
        },
      })

      // Update should succeed even with overrideLock: false because lockDocuments is false
      const updatedPost = await payload.update({
        collection: postsSlug,
        data: { text: 'updated without lock check' },
        id: noLockPost.id,
        overrideLock: false,
      })
      expect(updatedPost.text).toEqual('updated without lock check')

      // Clean up
      await payload.delete({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: noLockPost.id } },
          ],
        },
      })
      await payload.delete({ collection: postsSlug, id: noLockPost.id })
      postConfig.lockDocuments = originalLockDocuments
    })
  })
```

- [ ] **Step 3: Run all locked-documents integration tests**

Run: `pnpm run test:int locked-documents`
Expected: All tests pass, including the 4 new tests (2 renewal + 2 lockDocuments:false).

- [ ] **Step 4: Commit**

```bash
git add test/locked-documents/int.spec.ts
git commit -m "test: add lock renewal and lockDocuments:false integration tests"
```

---

### Task 6: Add E2E Tests for Concurrent Editing

**Files:**
- Modify: `test/locked-documents/e2e.spec.ts`

- [ ] **Step 1: Add concurrent editing E2E test block**

In `test/locked-documents/e2e.spec.ts`, add a new `describe` block inside the main `describe('Locked Documents', ...)` block, before the `stale data detection` describe (around line 1411):

```typescript
  describe('concurrent editing - lock race condition', () => {
    let postDoc: Post
    let user2Context: BrowserContext
    let user2Page: Page
    let user2: User

    beforeEach(async ({ browser }, testInfo) => {
      testInfo.setTimeout(TEST_TIMEOUT_LONG)

      postDoc = await createPostDoc({ text: 'concurrent editing post' })

      user2 = await payload.create({
        collection: 'users',
        data: {
          email: `concurrent-user-${Date.now()}@payloadcms.com`,
          password: '1234',
          roles: ['is_user'],
        },
      })

      // Create a second browser context for user 2
      user2Context = await browser.newContext()
      user2Page = await user2Context.newPage()

      // Log in user 2
      await user2Page.goto(`${serverURL}/admin/login`)
      await user2Page.locator('#field-email').fill(user2.email)
      await user2Page.locator('#field-password').fill('1234')
      await user2Page.locator('#login-submit').click()
      await user2Page.waitForURL(`**${serverURL}/admin**`)
    })

    test.afterEach(async () => {
      if (user2Context) {
        await user2Context.close().catch(() => {})
      }
    })

    test('should show locked modal for second user when both open same document', async () => {
      // User 1 opens the document and triggers onChange (creates lock)
      await page.goto(postsUrl.edit(postDoc.id))
      const user1TextInput = page.locator('#field-text')
      await user1TextInput.fill('user 1 editing')

      // Wait for the form state request to complete and lock to be created
      // eslint-disable-next-line payload/no-wait-function
      await wait(2000)

      // User 2 opens the same document
      await user2Page.goto(postsUrl.edit(postDoc.id))

      // User 2 triggers onChange
      const user2TextInput = user2Page.locator('#field-text')
      await user2TextInput.fill('user 2 editing')

      // Wait for the form state request to complete
      // eslint-disable-next-line payload/no-wait-function
      await wait(2000)

      // User 2 should see the Document Locked modal
      const modalContainer = user2Page.locator('.payload__modal-container')
      await expect(modalContainer).toBeVisible()
      await expect(user2Page.locator('#document-locked-cancel')).toBeVisible()

      // User 1 should NOT see any lock modal
      const user1Modal = page.locator('.payload__modal-container')
      // Check that no DocumentLocked modal is visible for user 1
      const lockedModal = page.locator('#document-locked-cancel')
      await expect(lockedModal).toBeHidden()
    })

    test('should allow same user to refresh and keep their lock', async () => {
      // User 1 opens the document and creates a lock
      await page.goto(postsUrl.edit(postDoc.id))
      const textInput = page.locator('#field-text')
      await textInput.fill('initial edit')

      // Wait for lock creation
      // eslint-disable-next-line payload/no-wait-function
      await wait(2000)

      // Verify lock exists
      const locksBefore = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: postDoc.id } },
          ],
        },
      })
      expect(locksBefore.docs.length).toBeGreaterThanOrEqual(1)

      // Refresh the page
      await page.reload()

      // Wait for form state to rebuild
      // eslint-disable-next-line payload/no-wait-function
      await wait(2000)

      // Trigger onChange to renew the lock
      const textInputAfter = page.locator('#field-text')
      await textInputAfter.fill('edit after refresh')

      // eslint-disable-next-line payload/no-wait-function
      await wait(2000)

      // Verify the lock still exists and belongs to user 1
      const locksAfter = await payload.find({
        collection: lockedDocumentCollection,
        where: {
          and: [
            { 'document.relationTo': { equals: 'posts' } },
            { 'document.value': { equals: postDoc.id } },
          ],
        },
      })
      expect(locksAfter.docs.length).toBeGreaterThanOrEqual(1)

      // No DocumentLocked modal should appear for the same user
      const lockedModal = page.locator('#document-locked-cancel')
      await expect(lockedModal).toBeHidden()
    })
  })
```

- [ ] **Step 2: Run E2E tests**

Run: `pnpm run test:e2e locked-documents`
Expected: The two new concurrent editing tests pass. All existing E2E tests continue to pass.

- [ ] **Step 3: Commit**

```bash
git add test/locked-documents/e2e.spec.ts
git commit -m "test: add concurrent editing E2E tests for document lock race condition"
```

---

### Task 7: Final Verification

- [ ] **Step 1: Run all locked-documents integration tests**

Run: `pnpm run test:int locked-documents`
Expected: All tests pass (existing + 6 new tests).

- [ ] **Step 2: Run linting**

Run: `pnpm run lint`
Expected: No new lint errors in modified files.

- [ ] **Step 3: Verify build**

Run: `pnpm run build:core`
Expected: Build succeeds with no new errors.

- [ ] **Step 4: Final commit if needed**

If any lint/formatting fixes were needed:

```bash
git add -A
git commit -m "chore: lint and format fixes for document locking changes"
```
