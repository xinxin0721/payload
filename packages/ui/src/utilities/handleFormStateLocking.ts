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

    // If locking is explicitly disabled for this collection/global, skip lock operations
    if (lockDocumentsProp === false) {
      return result
    }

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
        sort: 'updatedAt',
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
        // Uses overrideAccess: true because we need to see ALL locks regardless of owner
        const allActiveLocks = await req.payload.find({
          collection: 'payload-locked-documents',
          depth: 1,
          limit: 10,
          overrideAccess: true,
          pagination: false,
          sort: 'updatedAt',
          where: lockedDocumentQuery,
        })

        if (allActiveLocks.docs && allActiveLocks.docs.length > 1) {
          // Multiple active locks exist — race condition occurred
          // Keep the earliest lock (first after sorting by updatedAt ascending)
          const earliestLock = allActiveLocks.docs[0]
          const earliestOwnerID = extractUserID(earliestLock?.user?.value)

          if (earliestOwnerID !== req.user.id) {
            // Current user lost the race — delete their lock(s)
            const loserIDs: string[] = []
            for (const lock of allActiveLocks.docs) {
              const ownerID = extractUserID(lock?.user?.value)
              if (ownerID === req.user.id) {
                loserIDs.push(String(lock.id))
              }
            }
            if (loserIDs.length > 0) {
              await req.payload.db.deleteMany({
                collection: 'payload-locked-documents',
                where: { id: { in: loserIDs } },
              })
            }
            // Return the winner's info
            result = {
              isLocked: true,
              lastEditedAt: earliestLock.updatedAt,
              user: earliestLock.user?.value,
            }
          } else {
            // Current user won the race — delete other users' locks
            const otherIDs: string[] = []
            for (const lock of allActiveLocks.docs) {
              const ownerID = extractUserID(lock?.user?.value)
              if (ownerID !== req.user.id) {
                otherIDs.push(String(lock.id))
              }
            }
            if (otherIDs.length > 0) {
              await req.payload.db.deleteMany({
                collection: 'payload-locked-documents',
                where: { id: { in: otherIDs } },
              })
            }
            // Update result to the earliest lock (which is the current user's)
            result = {
              isLocked: true,
              lastEditedAt: earliestLock.updatedAt,
              user: earliestLock.user?.value,
            }
          }
        }
      } else {
        // If NO ACTIVE lock document exists, first delete any expired locks and then create a fresh lock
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
