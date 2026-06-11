/* eslint-disable vitest/no-conditional-expect */
import type { Payload, SanitizedCollectionConfig, SanitizedGlobalConfig } from 'payload'

import path from 'path'
import { Locked, NotFound } from 'payload'
import { wait } from 'payload/shared'
import { fileURLToPath } from 'url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Post, User } from './payload-types.js'

import { initPayloadInt } from '../__helpers/shared/initPayloadInt.js'
import { devUser } from '../credentials.js'
import { menuSlug } from './globals/Menu/index.js'
// eslint-disable-next-line payload/no-relative-monorepo-imports
import { handleFormStateLocking } from '../../packages/ui/src/utilities/handleFormStateLocking.js'
import { pagesSlug, postsSlug } from './slugs.js'

const lockedDocumentCollection = 'payload-locked-documents'

let payload: Payload

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

describe('Locked documents', () => {
  let post: Post
  let user: any
  let user2: any
  let postConfig: SanitizedCollectionConfig

  beforeAll(async () => {
    // @ts-expect-error: initPayloadInt does not have a proper type definition
    ;({ payload } = await initPayloadInt(dirname))

    postConfig = payload.config.collections.find(
      ({ slug }) => slug === postsSlug,
    ) as SanitizedCollectionConfig

    const loginResult = await payload.login({
      collection: 'users',
      data: {
        email: devUser.email,
        password: devUser.password,
      },
    })

    user = loginResult.user

    user2 = await payload.create({
      collection: 'users',
      data: {
        email: 'test@payloadcms.com',
        password: 'test',
      },
    })

    post = await payload.create({
      collection: postsSlug,
      data: {
        text: 'some post',
      },
    })

    await payload.create({
      collection: pagesSlug,
      data: {
        text: 'some page',
      },
    })

    await payload.updateGlobal({
      slug: menuSlug,
      data: {
        globalText: 'global text',
      },
    })
  })

  afterAll(async () => {
    await payload.destroy()
  })

  afterEach(() => {
    postConfig.lockDocuments = { duration: 300 }
  })

  it('should update unlocked document - collection', async () => {
    const updatedPost = await payload.update({
      collection: postsSlug,
      data: {
        text: 'updated post',
      },
      id: post.id,
    })

    expect(updatedPost.text).toEqual('updated post')
  })

  it('should update unlocked document - global', async () => {
    const updatedGlobalMenu = await payload.updateGlobal({
      slug: menuSlug,
      data: {
        globalText: 'updated global text',
      },
    })

    expect(updatedGlobalMenu.globalText).toEqual('updated global text')
  })

  it('should delete unlocked document - collection', async () => {
    const { docs } = await payload.find({
      collection: postsSlug,
      depth: 0,
    })

    expect(docs).toHaveLength(2)

    await payload.delete({
      collection: postsSlug,
      id: post.id,
    })

    const { docs: deletedResults } = await payload.find({
      collection: postsSlug,
      depth: 0,
    })

    expect(deletedResults).toHaveLength(1)
  })

  it('should allow update of stale locked document - collection', async () => {
    const newPost2 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 2',
      },
    })

    // Set lock duration to 1 second for testing purposes
    postConfig.lockDocuments = { duration: 1 }

    // Give locking ownership to another user
    const lockedDocInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: {
          relationTo: 'posts',
          value: newPost2.id,
        },
        globalSlug: undefined,
      },
    })

    await wait(1100)

    const updateLockedDoc = await payload.update({
      collection: postsSlug,
      data: {
        text: 'updated post 2',
      },
      overrideLock: false,
      id: newPost2.id,
    })
    postConfig.lockDocuments = { duration: 300 }

    // Should allow update since editedAt date is past expiration duration.
    // Therefore the document is considered stale
    expect(updateLockedDoc.text).toEqual('updated post 2')

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedDocInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedDocInstance.id },
      },
    })

    // Updating a document with the local API should not keep a stored doc
    // in the payload-locked-documents collection
    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should allow update of stale locked document - global', async () => {
    // Set lock duration to 1 second for testing purposes
    const globalConfig = payload.config.globals.find(
      ({ slug }) => slug === menuSlug,
    ) as SanitizedGlobalConfig
    globalConfig.lockDocuments = { duration: 1 }
    // Give locking ownership to another user
    const lockedGlobalInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: undefined,
        globalSlug: menuSlug,
      },
    })

    await wait(1100)

    const updateGlobalLockedDoc = await payload.updateGlobal({
      data: {
        globalText: 'global text 2',
      },
      overrideLock: false,
      slug: menuSlug,
    })
    globalConfig.lockDocuments = { duration: 300 }

    // Should allow update since editedAt date is past expiration duration.
    // Therefore the document is considered stale
    expect(updateGlobalLockedDoc.globalText).toEqual('global text 2')

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedGlobalInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedGlobalInstance.id },
      },
    })

    // Updating a document with the local API should not keep a stored doc
    // in the payload-locked-documents collection
    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should not allow update of locked document - collection', async () => {
    const newPost = await payload.create({
      collection: postsSlug,
      data: {
        text: 'some post',
      },
    })

    // Give locking ownership to another user
    await payload.create({
      collection: lockedDocumentCollection,
      data: {
        document: {
          relationTo: 'posts',
          value: newPost.id,
        },
        globalSlug: undefined,
        user: {
          relationTo: 'users',
          value: user2.id,
        },
      },
    })

    try {
      await payload.update({
        collection: postsSlug,
        data: {
          text: 'updated post',
        },
        overrideLock: false, // necessary to trigger the lock check
        id: newPost.id,
      })
    } catch (error: any) {
      expect(error).toBeInstanceOf(Locked)
      expect(error.message).toMatch(/currently locked by another user and cannot be updated/)
    }

    const updatedPost = await payload.findByID({
      collection: postsSlug,
      id: newPost.id,
    })

    // Should not allow update - expect data not to change
    expect(updatedPost.text).toEqual('some post')
  })

  it('should not allow update of locked document - global', async () => {
    // Give locking ownership to another user
    await payload.create({
      collection: lockedDocumentCollection,
      data: {
        document: undefined,
        globalSlug: menuSlug,
        user: {
          relationTo: 'users',
          value: user2.id,
        },
      },
    })

    try {
      await payload.updateGlobal({
        data: {
          globalText: 'updated global text',
        },
        overrideLock: false, // necessary to trigger the lock check
        slug: menuSlug,
      })
    } catch (error: any) {
      expect(error).toBeInstanceOf(Locked)
      expect(error.message).toMatch(/currently locked by another user and cannot be updated/)
    }

    const updatedGlobalMenu = await payload.findGlobal({
      slug: menuSlug,
    })

    // Should not allow update - expect data not to change
    expect(updatedGlobalMenu.globalText).toEqual('global text 2')
  })

  // Try to delete locked document (collection)
  it('should not allow delete of locked document - collection', async () => {
    const newPost3 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 3',
      },
    })

    // Give locking ownership to another user
    await payload.create({
      collection: lockedDocumentCollection,
      data: {
        document: {
          relationTo: 'posts',
          value: newPost3.id,
        },
        globalSlug: undefined,
        user: {
          relationTo: 'users',
          value: user2.id,
        },
      },
    })

    try {
      await payload.delete({
        collection: postsSlug,
        id: newPost3.id,
        overrideLock: false, // necessary to trigger the lock check
      })
    } catch (error: any) {
      expect(error).toBeInstanceOf(Locked)
      expect(error.message).toMatch(/currently locked and cannot be deleted/)
    }

    const findPostDocs = await payload.find({
      collection: postsSlug,
      where: {
        id: { equals: newPost3.id },
      },
    })

    expect(findPostDocs.docs).toHaveLength(1)
  })

  it('should allow delete of stale locked document - collection', async () => {
    const newPost4 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 4',
      },
    })

    // Set lock duration to 1 second for testing purposes
    postConfig.lockDocuments = { duration: 1 }

    // Give locking ownership to another user
    const lockedDocInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: {
          relationTo: 'posts',
          value: newPost4.id,
        },
        globalSlug: undefined,
      },
    })

    await wait(1100)

    await payload.delete({
      collection: postsSlug,
      id: newPost4.id,
      overrideLock: false,
    })

    const findPostDocs = await payload.find({
      collection: postsSlug,
      where: {
        id: { equals: newPost4.id },
      },
    })

    expect(findPostDocs.docs).toHaveLength(0)

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedDocInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedDocInstance.id },
      },
    })

    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should allow update of locked document w/ overrideLock flag - collection', async () => {
    const newPost5 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 5',
      },
    })

    // Give locking ownership to another user
    const lockedDocInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: {
          relationTo: 'posts',
          value: newPost5.id,
        },
        globalSlug: undefined,
      },
    })

    const updateLockedDoc = await payload.update({
      collection: postsSlug,
      data: {
        text: 'updated post 5',
      },
      id: newPost5.id,
      overrideLock: true,
    })

    // Should allow update since using overrideLock flag
    expect(updateLockedDoc.text).toEqual('updated post 5')

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedDocInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedDocInstance.id },
      },
    })

    // Updating a document with the local API should not keep a stored doc
    // in the payload-locked-documents collection
    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should allow update of locked document w/ overrideLock flag - global', async () => {
    // Give locking ownership to another user
    const lockedGlobalInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        globalSlug: menuSlug,
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: undefined,
      },
    })

    const updateGlobalLockedDoc = await payload.updateGlobal({
      data: {
        globalText: 'updated global text 2',
      },
      slug: menuSlug,
      overrideLock: true,
    })

    // Should allow update since using overrideLock flag
    expect(updateGlobalLockedDoc.globalText).toEqual('updated global text 2')

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedGlobalInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedGlobalInstance.id },
      },
    })

    // Updating a document with the local API should not keep a stored doc
    // in the payload-locked-documents collection
    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should allow delete of locked document w/ overrideLock flag - collection', async () => {
    const newPost6 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 6',
      },
    })

    // Give locking ownership to another user
    const lockedDocInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: {
          relationTo: 'posts',
          value: newPost6.id,
        },
        globalSlug: undefined,
      },
    })

    await payload.delete({
      collection: postsSlug,
      id: newPost6.id,
      overrideLock: true,
    })

    const findPostDocs = await payload.find({
      collection: postsSlug,
      where: {
        id: { equals: newPost6.id },
      },
    })

    expect(findPostDocs.docs).toHaveLength(0)

    // Check to make sure the document does not exist in payload-locked-documents anymore
    try {
      await payload.findByID({
        collection: lockedDocumentCollection,
        id: lockedDocInstance.id,
      })
    } catch (error) {
      expect(error).toBeInstanceOf(NotFound)
    }

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        id: { equals: lockedDocInstance.id },
      },
    })

    expect(docsFromLocksCollection.docs).toHaveLength(0)
  })

  it('should allow take over on locked doc (simulates take over modal from admin ui)', async () => {
    const newPost7 = await payload.create({
      collection: postsSlug,
      data: {
        text: 'new post 7',
      },
    })

    const lockedDocInstance = await payload.create({
      collection: lockedDocumentCollection,
      data: {
        user: {
          relationTo: 'users',
          value: user2.id,
        },
        document: {
          relationTo: 'posts',
          value: newPost7.id,
        },
        globalSlug: undefined,
      },
    })

    // This is the take over action - changing the user to the current user
    await payload.update({
      collection: 'payload-locked-documents',
      data: {
        user: { relationTo: 'users', value: user?.id },
      },
      id: lockedDocInstance.id,
    })

    const docsFromLocksCollection = await payload.find({
      collection: lockedDocumentCollection,
      where: {
        'user.value': { equals: user.id },
      },
    })

    expect(docsFromLocksCollection.docs).toHaveLength(1)
    expect((docsFromLocksCollection.docs[0]?.user.value as User)?.id).toEqual(user.id)
  })

  describe('concurrent lock race condition', () => {
    it('should resolve duplicate locks keeping only the earliest', async () => {
      const racePost = await payload.create({
        collection: postsSlug,
        data: { text: 'race condition post' },
      })

      // Manually create two lock records to simulate a race condition
      const _lock1 = await payload.create({
        collection: lockedDocumentCollection,
        data: {
          document: { relationTo: 'posts', value: racePost.id },
          globalSlug: undefined,
          user: { relationTo: 'users', value: user.id },
        },
      })

      // Small delay to ensure different updatedAt timestamps
      await wait(100)

      const _lock2 = await payload.create({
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

      // Simulate user2 calling handleFormStateLocking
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
      const lockedUserID = typeof result.user === 'object' ? result.user.id : result.user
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

      const remainingLockOwner =
        typeof afterCount.docs[0]?.user?.value === 'object'
          ? afterCount.docs[0].user.value.id
          : afterCount.docs[0]?.user?.value
      expect(remainingLockOwner).toBe(user.id)

      // Clean up using db.deleteMany to avoid MongoDB deleteOne adapter bug
      await payload.db.deleteMany({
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
        user,
      } as any

      const result = await handleFormStateLocking({
        id: racePost2.id,
        collectionSlug: postsSlug,
        req: mockReq,
      })

      // user1 should see their own lock
      expect(result.isLocked).toBe(true)
      const lockedUserID = typeof result.user === 'object' ? result.user.id : result.user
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

      // Clean up using db.deleteMany to avoid MongoDB deleteOne adapter bug
      await payload.db.deleteMany({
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
        user,
      } as any

      const result = await handleFormStateLocking({
        id: renewalPost.id,
        collectionSlug: postsSlug,
        req: mockReq,
        updateLastEdited: true,
      })

      // Should return the current user's lock
      expect(result.isLocked).toBe(true)
      const lockedUserID = typeof result.user === 'object' ? result.user.id : result.user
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

      // The lock's updatedAt should be newer than or equal to the initial one
      const renewedUpdatedAt = new Date(lockCount.docs[0].updatedAt).getTime()
      expect(renewedUpdatedAt).toBeGreaterThanOrEqual(initialUpdatedAt)

      // Clean up using db.deleteMany to avoid MongoDB deleteOne adapter bug
      await payload.db.deleteMany({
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
        user,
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

      // Clean up using db.deleteMany to avoid MongoDB deleteOne adapter bug
      await payload.db.deleteMany({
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

  describe('lockDocuments disabled', () => {
    it('should not create lock for collection with lockDocuments: false', async () => {
      const pageDoc = await payload.create({
        collection: pagesSlug,
        data: { text: 'no lock page' },
      })

      const mockReq = {
        payload,
        user,
      } as any

      // handleFormStateLocking should not create a lock for pages (lockDocuments: false)
      await handleFormStateLocking({
        id: pageDoc.id,
        collectionSlug: pagesSlug,
        req: mockReq,
      })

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

      // Clean up using db.deleteMany to avoid MongoDB deleteOne adapter bug
      await payload.db.deleteMany({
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
})
