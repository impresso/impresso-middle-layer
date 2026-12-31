import { strict as assert } from 'assert'
import { CollectionsService } from '@/services/collections/collections.class.js'
import { Service as UsersService } from '@/services/users/users.class.js'
import {
  setupTestApp,
  withConfig,
  withDatabase,
  withQueueService,
  withRedisCelery,
  withSolr,
} from '../../../helpers/app.js'
import User from '@/models/users.model.js'
import UserCollection from '@/models/user-collection.js'

const mockUser1 = {
  uid: 'user1',
  id: 1,
  username: 'local-1',
  firstname: 'First 1',
  lastname: 'Last 1',
  email: 'user1@example.com',
  password: 'test',
}

const mockUser2 = {
  uid: 'user2',
  id: 2,
  username: 'local-2',
  firstname: 'First 2',
  lastname: 'Last 2',
  email: 'user2@example.com',
  password: 'test',
}

const mockCollectionForUser1 = {
  id: 'coll1',
  creatorId: mockUser1.id,
  name: 'Collection 1',
  description: 'Description for collection 1',
  status: 'PRI',
  creationDate: new Date('2026-01-01T00:00:00Z'),
  lastModifiedDate: new Date('2026-08-02T00:00:00Z'),
}

const mockCollectionForUser2 = {
  id: 'coll2',
  creatorId: mockUser2.id,
  name: 'Collection 2',
  description: 'Description for collection 2',
  status: 'PRI',
  creationDate: new Date('2026-02-01T00:00:00Z'),
  lastModifiedDate: new Date('2026-08-03T00:00:00Z'),
}

const mockCollectionForUser1b = {
  id: 'coll3',
  creatorId: mockUser1.id,
  name: 'Collection 3',
  description: 'Description for collection 3',
  status: 'PRI',
  creationDate: new Date('2026-03-01T00:00:00Z'),
  lastModifiedDate: new Date('2026-08-04T00:00:00Z'),
}

const mockCollections = [mockCollectionForUser1, mockCollectionForUser2, mockCollectionForUser1b]

describe('CollectionsService', () => {
  let testApp: ReturnType<
    typeof setupTestApp<
      [
        ReturnType<typeof withDatabase>,
        ReturnType<typeof withRedisCelery>,
        ReturnType<typeof withSolr>,
        ReturnType<typeof withQueueService>,
      ]
    >
  >
  let userModel: ReturnType<typeof User.sequelize>
  let userCollectionModel: ReturnType<typeof UserCollection.initialize>
  let service: CollectionsService

  before(async () => {
    testApp = setupTestApp(withDatabase(), withRedisCelery(), withSolr(), withQueueService())
    userModel = User.sequelize(testApp.sequelize)
    userCollectionModel = UserCollection.initialize(testApp.sequelize)
    await testApp.sequelize.sync({ force: true })
    service = new CollectionsService(testApp.app)
  })

  after(async () => {
    await testApp.teardown()
  })

  beforeEach(async () => {
    await testApp.sequelize.truncate({ cascade: true })
  })

  it('locks only a live collection belonging to the writer', async () => {
    await userModel.create(mockUser1 as any)
    await userCollectionModel.create(mockCollectionForUser1 as any)
    let writes = 0
    const write = async () => {
      writes++
    }
    await service.withLockedCollection('coll1', '1', write)
    await assert.rejects(service.withLockedCollection('coll1', '2', write), /Collection not found/)
    await userCollectionModel.update({ status: 'DEL' }, { where: { id: 'coll1' } })
    await assert.rejects(service.withLockedCollection('coll1', '1', write), /Collection not found/)
    assert.equal(writes, 1)
  })

  describe('find', () => {
    it('returns the authenticated user collections with item counts from Solr', async () => {
      // create the collection in the database for user1
      await userModel.create(mockUser1 as any)
      await userModel.create(mockUser2 as any)
      await userCollectionModel.bulkCreate([mockCollectionForUser1 as any, mockCollectionForUser2 as any])
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      // mock the Solr facet response used to compute `totalItems` for the created collection
      testApp.mockSolr.select = async () => ({
        response: { docs: [], numFound: 0 },
        facets: {
          collections: {
            buckets: [
              { val: `${mockUser1.id}_${mockCollectionForUser1.id}`, count: 5 },
              { val: `${mockUser2.id}_${mockCollectionForUser2.id}`, count: 3 },
            ],
          },
        },
      })

      const result = await service.find({ query: {}, user: slimUser })
      console.log('result:', result) // Log the result for debugging
      assert.strictEqual(result.pagination.total, 1)
      assert.strictEqual(result.data.length, 1)
      assert.strictEqual(result.data[0].id, mockCollectionForUser1.id)
      assert.strictEqual(result.data[0].description, mockCollectionForUser1.description)
      assert.strictEqual(result.data[0].totalItems, 5)
      // user 1 is assigned to collection 1, so it should not be any collection 2
      const result2 = await service.find({ query: { term: 'Collection 2' }, user: slimUser })
      assert.strictEqual(result2.pagination.total, 0)
      assert.strictEqual(result2.data.length, 0)

      // get collection 2 for user2
      const slimUser2 = { id: mockUser2.id, uid: mockUser2.uid } as any
      const result3 = await service.find({ query: {}, user: slimUser2 })
      assert.strictEqual(result3.pagination.total, 1)
      assert.strictEqual(result3.data.length, 1)
      assert.strictEqual(result3.data[0].id, mockCollectionForUser2.id)
      assert.strictEqual(result3.data[0].description, mockCollectionForUser2.description)
      assert.strictEqual(result3.data[0].totalItems, 3)

      // search for user 2 collection 2
      const result4 = await service.find({ query: { term: 'Collection 2' }, user: slimUser2 })
      assert.strictEqual(result4.pagination.total, 1)
      assert.strictEqual(result4.data.length, 1)
      assert.strictEqual(result4.data[0].id, mockCollectionForUser2.id)
      assert.strictEqual(result4.data[0].description, mockCollectionForUser2.description)
      assert.strictEqual(result4.data[0].totalItems, 3)
    })

    it('returns an empty result when no user is authenticated', async () => {
      const result = await service.find({ query: {} } as any)
      assert.deepStrictEqual(result, { data: [], pagination: { limit: 10, offset: 0, total: 0 } })
    })

    it('orders results by creationDate when order_by is set', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.bulkCreate([mockCollectionForUser1 as any, mockCollectionForUser1b as any])
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      testApp.mockSolr.select = async () => ({
        response: { docs: [], numFound: 0 },
        facets: { collections: { buckets: [] } },
      })

      // creationDate ascending: collection 1 (2026-01-01) then collection 3 (2026-03-01)
      const resultAsc = await service.find({ query: { order_by: 'creationDate' }, user: slimUser })
      assert.strictEqual(resultAsc.data.length, 2)
      assert.strictEqual(resultAsc.data[0].id, mockCollectionForUser1.id)
      assert.strictEqual(resultAsc.data[1].id, mockCollectionForUser1b.id)

      // creationDate descending: collection 3 (2026-03-01) then collection 1 (2026-01-01)
      const resultDesc = await service.find({ query: { order_by: '-creationDate' }, user: slimUser })
      assert.strictEqual(resultDesc.data.length, 2)
      assert.strictEqual(resultDesc.data[0].id, mockCollectionForUser1b.id)
      assert.strictEqual(resultDesc.data[1].id, mockCollectionForUser1.id)
    })

    it('includes public and shared collections when includePublic is true', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.bulkCreate([
        { ...mockCollectionForUser1, status: 'PRI' },
        { ...mockCollectionForUser1b, status: 'PUB' },
      ] as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      testApp.mockSolr.select = async () => ({
        response: { docs: [], numFound: 0 },
        facets: { collections: { buckets: [] } },
      })

      const result = await service.find({ query: { includePublic: true }, user: slimUser })
      assert.strictEqual(result.pagination.total, 2)
      assert.deepStrictEqual(
        result.data.map(collection => collection.id).sort(),
        [mockCollectionForUser1.id, mockCollectionForUser1b.id].sort()
      )
      const publicCollection = result.data.find(collection => collection.id === mockCollectionForUser1b.id)
      assert.strictEqual(publicCollection?.accessLevel, 'public')

      // default behaviour: only private collections
      const resultDefault = await service.find({ query: {}, user: slimUser })
      assert.strictEqual(resultDefault.pagination.total, 1)
      assert.strictEqual(resultDefault.data[0].id, mockCollectionForUser1.id)
    })
  })

  describe('patch', () => {
    beforeEach(async () => {
      // queue calls are captured for the whole suite; reset them between patch tests
      testApp.queueServiceCalls.length = 0
      testApp.mockSolr.select = async () => ({
        response: { docs: [], numFound: 0 },
        facets: { collections: { buckets: [] } },
      })
    })

    it('queues a visibility update job when accessLevel changes from private to public', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create(mockCollectionForUser1 as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const result = await service.patch(mockCollectionForUser1.id, { accessLevel: 'public' }, { user: slimUser })
      assert.strictEqual(result.accessLevel, 'public')

      const visibilityCalls = testApp.queueServiceCalls.filter(
        call => call.method === 'updateCollectionItemsVisibility'
      )
      assert.strictEqual(visibilityCalls.length, 1)
      assert.deepStrictEqual(visibilityCalls[0].data, {
        userId: String(mockUser1.id),
        collectionId: mockCollectionForUser1.id,
        visibility: 'pub',
      })
    })

    it('queues a visibility update job when accessLevel changes from public to private', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create({ ...mockCollectionForUser1, status: 'PUB' } as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const result = await service.patch(mockCollectionForUser1.id, { accessLevel: 'private' }, { user: slimUser })
      assert.strictEqual(result.accessLevel, 'private')

      const visibilityCalls = testApp.queueServiceCalls.filter(
        call => call.method === 'updateCollectionItemsVisibility'
      )
      assert.strictEqual(visibilityCalls.length, 1)
      assert.deepStrictEqual(visibilityCalls[0].data, {
        userId: String(mockUser1.id),
        collectionId: mockCollectionForUser1.id,
        visibility: 'pri',
      })
    })

    it('does not queue a visibility update job when accessLevel is unchanged', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create(mockCollectionForUser1 as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const result = await service.patch(mockCollectionForUser1.id, { accessLevel: 'private' }, { user: slimUser })
      assert.strictEqual(result.accessLevel, 'private')

      const visibilityCalls = testApp.queueServiceCalls.filter(
        call => call.method === 'updateCollectionItemsVisibility'
      )
      assert.strictEqual(visibilityCalls.length, 0)
    })

    it('does not queue a visibility update job when only title is patched', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create(mockCollectionForUser1 as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const result = await service.patch(mockCollectionForUser1.id, { title: 'Renamed collection' }, { user: slimUser })
      assert.strictEqual(result.title, 'Renamed collection')

      const visibilityCalls = testApp.queueServiceCalls.filter(
        call => call.method === 'updateCollectionItemsVisibility'
      )
      assert.strictEqual(visibilityCalls.length, 0)
    })

    it('queues a visibility update job for shared collections flipped to public or private', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create({ ...mockCollectionForUser1, status: 'SHA' } as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const publicResult = await service.patch(mockCollectionForUser1.id, { accessLevel: 'public' }, { user: slimUser })
      assert.strictEqual(publicResult.accessLevel, 'public')

      const backToPrivateResult = await service.patch(
        mockCollectionForUser1.id,
        { accessLevel: 'private' },
        { user: slimUser }
      )
      assert.strictEqual(backToPrivateResult.accessLevel, 'private')

      const visibilityCalls = testApp.queueServiceCalls.filter(
        call => call.method === 'updateCollectionItemsVisibility'
      )
      assert.strictEqual(visibilityCalls.length, 2)
      assert.deepStrictEqual(visibilityCalls[0].data, {
        userId: String(mockUser1.id),
        collectionId: mockCollectionForUser1.id,
        visibility: 'pub',
      })
      assert.deepStrictEqual(visibilityCalls[1].data, {
        userId: String(mockUser1.id),
        collectionId: mockCollectionForUser1.id,
        visibility: 'pri',
      })
    })

    it('persists the new status before queueing the visibility job', async () => {
      await userModel.create(mockUser1 as any)
      await userCollectionModel.create(mockCollectionForUser1 as any)
      const slimUser = { id: mockUser1.id, uid: mockUser1.uid } as any

      const statusesAtEnqueue: (string | undefined)[] = []
      const originalEnqueue = testApp.queueService.updateCollectionItemsVisibility.bind(testApp.queueService)
      testApp.queueService.updateCollectionItemsVisibility = async (data: any) => {
        const row = await userCollectionModel.findOne({ where: { id: data.collectionId } })
        statusesAtEnqueue.push(row?.status)
        return originalEnqueue(data)
      }

      try {
        await service.patch(mockCollectionForUser1.id, { accessLevel: 'public' }, { user: slimUser })
      } finally {
        testApp.queueService.updateCollectionItemsVisibility = originalEnqueue
      }

      assert.deepStrictEqual(statusesAtEnqueue, ['PUB'])
    })
  })
})
