import { strict as assert } from 'assert'
import { BadRequest, Conflict, MethodNotAllowed, NotAuthenticated, NotFound } from '@feathersjs/errors'
import type { SlimUser } from '@/authentication.js'
import SearchQuery, { createSearchQueryId } from '@/models/search-queries.model.js'
import { SearchQueriesService } from '@/services/search-queries/search-queries.class.js'
import { setupTestApp, withDatabase } from '../../../helpers/app.js'

const user1: SlimUser = { id: 1, uid: 'local-user1', isStaff: false, bitmap: 0n, groups: [] }
const user2: SlimUser = { id: 2, uid: 'local-user2', isStaff: false, bitmap: 0n, groups: [] }
const date = new Date('2025-01-01T00:00:00.000Z')
const query1Data = 'data1'
const query2Data = 'data2'
const query3Data = 'data3'
const query1Id = createSearchQueryId(user1.uid, query1Data)
const query2Id = createSearchQueryId(user1.uid, query2Data)
const query3Id = createSearchQueryId(user2.uid, query3Data)

describe('SearchQueriesService', () => {
  let testApp: ReturnType<typeof setupTestApp<[ReturnType<typeof withDatabase>]>>
  let model: typeof SearchQuery
  let service: SearchQueriesService

  before(async () => {
    testApp = setupTestApp(withDatabase())
    service = new SearchQueriesService(testApp.app)
    model = SearchQuery.initialize(testApp.sequelize)
    await testApp.sequelize.sync({ force: true })
  })

  after(async () => {
    await testApp.teardown()
  })

  beforeEach(async () => {
    await testApp.sequelize.truncate({ cascade: true })
    await testApp.sequelize.getQueryInterface().bulkInsert('auth_user', [
      { id: 1, username: 'user1', email: 'user1@example.com', password: 'secret1' },
      { id: 2, username: 'user2', email: 'user2@example.com', password: 'secret2' },
    ])
    await testApp.sequelize.getQueryInterface().bulkInsert('profiles', [
      { id: 1, user_id: 1, uid: user1.uid },
      { id: 2, user_id: 2, uid: user2.uid },
    ])
    await model.bulkCreate([
      {
        id: query1Id,
        name: 'First',
        description: 'Description 1',
        data: query1Data,
        creatorId: user1.id,
        creationDate: date,
        lastModifiedDate: date,
        countItems: 2,
      },
      {
        id: query2Id,
        name: 'Second',
        description: 'Description 2',
        data: query2Data,
        creatorId: user1.id,
        creationDate: date,
        lastModifiedDate: date,
        countItems: 3,
      },
      {
        id: query3Id,
        name: 'Third',
        description: 'Description 3',
        data: query3Data,
        creatorId: user2.id,
        creationDate: date,
        lastModifiedDate: date,
        countItems: 4,
      },
    ])
  })

  it('lists only owned queries with the standard pagination envelope', async () => {
    const result = await service.find({ user: user1, query: { limit: 1, offset: 1 } })
    assert.deepEqual(result.pagination, { total: 2, limit: 1, offset: 1 })
    assert.equal(result.data.length, 1)
    assert.deepEqual(Object.keys(result).sort(), ['data', 'pagination'])
    assert.notEqual(result.data[0].id, query3Id)
    assert.equal((await service.find({ user: user2 })).pagination.total, 1)
    assert.equal((await service.find({ user: user1, query: { offset: 10 } })).data.length, 0)
    const attemptedOverride = { user: user1, where: { creatorId: user2.id } }
    const owned = await service.find(attemptedOverride)
    assert.equal(owned.pagination.total, 2)
    assert.ok(owned.data.every(item => item.id !== query3Id))
  })

  it('returns pagination for empty results and zero-size pages', async () => {
    assert.deepEqual(await service.find({ user: user1, query: { term: 'no matches', limit: 3, offset: 2 } }), {
      data: [],
      pagination: { total: 0, limit: 3, offset: 2 },
    })
    assert.deepEqual(await service.find({ user: user1, query: { limit: 0 } }), {
      data: [],
      pagination: { total: 2, limit: 0, offset: 0 },
    })
  })

  it('searches descriptions case-insensitively within the owner and paginates matches', async () => {
    const match = await service.find({ user: user1, query: { term: '  DESCRIPTION  ', limit: 1, offset: 1 } })
    assert.equal(match.pagination.total, 2)
    assert.equal(match.data.length, 1)
    assert.equal(match.data[0].id, query2Id)
    assert.equal((await service.find({ user: user1, query: { term: 'Description 3' } })).pagination.total, 0)
    assert.equal((await service.find({ user: user1, query: { term: 'First' } })).pagination.total, 0)
    assert.equal((await service.find({ user: user1, query: { term: '   ' } })).pagination.total, 2)
  })

  it('treats SQL wildcard characters as literal search text', async () => {
    await model.update({ description: '100% literal_under' }, { where: { id: query1Id } })
    assert.deepEqual(
      (await service.find({ user: user1, query: { term: '%' } })).data.map(row => row.id),
      [query1Id]
    )
    assert.deepEqual(
      (await service.find({ user: user1, query: { term: '_' } })).data.map(row => row.id),
      [query1Id]
    )
    assert.equal((await service.find({ user: user1, query: { term: '%literal' } })).pagination.total, 0)
    assert.equal((await service.find({ user: user1, query: { term: "' OR 1=1 --" } })).pagination.total, 0)
  })

  it('excludes null descriptions from search without dropping them from an unfiltered list', async () => {
    await model.create({
      id: createSearchQueryId(user1.uid, 'data4'),
      name: 'Null description',
      description: null,
      data: 'data4',
      creatorId: 1,
    })
    assert.equal((await service.find({ user: user1 })).pagination.total, 3)
    assert.equal((await service.find({ user: user1, query: { term: 'description' } })).pagination.total, 2)
  })

  it('counts each query once when the creator has several subscription datasets', async () => {
    const qi = testApp.sequelize.getQueryInterface()
    await qi.bulkInsert('impresso_datasetbitmapposition', [
      { id: 1, name: 'dataset-a', bitmap_position: 1, fullname: 'A', metadata: '{}' },
      { id: 2, name: 'dataset-b', bitmap_position: 2, fullname: 'B', metadata: '{}' },
    ])
    await qi.bulkInsert('impresso_userbitmap', [{ id: 1, user_id: 1 }])
    await qi.bulkInsert('impresso_userbitmap_subscriptions', [
      { userbitmap_id: 1, datasetbitmapposition_id: 1 },
      { userbitmap_id: 1, datasetbitmapposition_id: 2 },
    ])
    const result = await service.find({ user: user1 })
    assert.equal(result.pagination.total, 2)
    assert.equal(result.data.length, 2)
  })

  it('serializes null text columns as empty strings', async () => {
    const id = createSearchQueryId(user1.uid, 'data-null')
    await model.create({ id, name: null, description: null, data: null, creatorId: user1.id })
    const result = await service.get(id, { user: user1 })
    assert.equal(result.name, '')
    assert.equal(result.description, '')
    assert.equal(result.data, '')
  })

  it('orders by selected fields and breaks ties by ID', async () => {
    await model.update({ lastModifiedDate: new Date('2025-02-01T00:00:00Z') }, { where: { id: query2Id } })
    assert.deepEqual(
      (await service.find({ user: user1 })).data.map(row => row.id),
      [query2Id, query1Id]
    )
    assert.deepEqual(
      (await service.find({ user: user1, query: { order_by: 'name' } })).data.map(row => row.id),
      [query1Id, query2Id]
    )
    assert.deepEqual(
      (await service.find({ user: user1, query: { order_by: '-name' } })).data.map(row => row.id),
      [query2Id, query1Id]
    )
    assert.deepEqual(
      (await service.find({ user: user1, query: { order_by: '-countItems' } })).data.map(row => row.id),
      [query2Id, query1Id]
    )
    assert.deepEqual(
      (await service.find({ user: user1, query: { order_by: 'creationDate' } })).data.map(row => row.id),
      [query1Id, query2Id].sort()
    )
  })

  it('creates with an owner-derived ID and a redacted creator', async () => {
    const input = { name: 'Saved', description: 'Description', data: 'abc', countItems: '12', creatorId: 2 }
    const result = await service.create(input, { user: user1 })
    assert.equal(result.id, createSearchQueryId(user1.uid, 'abc'))
    assert.equal(result.countItems, 12)
    assert.deepEqual(result.creator, { uid: user1.uid, username: 'user1' })
    assert.equal((await model.unscoped().findByPk(result.id))?.creatorId, 1)
    const json = JSON.stringify(result)
    assert.ok(!json.includes('secret1'))
    assert.ok(!json.includes('user1@example.com'))
    assert.ok(!json.includes('creatorId'))
  })

  it('preserves long saved query data', async () => {
    const data = 'x'.repeat(2048)
    const created = await service.create(
      { name: 'Long query', description: 'Description', data, countItems: 0 },
      { user: user1 }
    )
    assert.equal((await service.get(created.id, { user: user1 })).data, data)
  })

  it('allows duplicate names but reports duplicate IDs as conflicts', async () => {
    const duplicateName = await service.create(
      { name: 'First', description: 'Description', data: 'new', countItems: 0 },
      { user: user1 }
    )
    assert.equal(duplicateName.name, 'First')
    await service.create({ name: 'New', description: 'Description', data: 'abc', countItems: 0 }, { user: user1 })
    await assert.rejects(
      service.create({ name: 'Different', description: 'Description', data: 'abc', countItems: 0 }, { user: user1 }),
      Conflict
    )
  })

  it('enforces unsigned counts and the 50-character ID limit', async () => {
    for (const countItems of [-1, 4294967296, '-1', '4294967296', 'not-a-number']) {
      await assert.rejects(
        service.create({ name: 'Other', description: 'Description', data: 'other', countItems }, { user: user1 }),
        { name: 'BadRequest', message: 'countItems must be an unsigned 32-bit integer' }
      )
    }
    const created = await service.create(
      { name: 'Maximum', description: 'Description', data: 'maximum', countItems: '4294967295' },
      { user: user1 }
    )
    assert.equal(created.countItems, 4294967295)
    await assert.rejects(service.patch(query1Id, { countItems: 4294967296 }, { user: user1 }), BadRequest)
    await assert.rejects(
      service.create(
        { name: 'Long ID', description: 'Description', data: 'long-id', countItems: 0 },
        { user: { ...user1, uid: 'a'.repeat(18) } }
      ),
      { name: 'BadRequest', message: 'Search query ID exceeds 50 characters' }
    )
  })

  it('gets only an owned record', async () => {
    assert.equal((await service.get(query1Id, { user: user1 })).id, query1Id)
    for (const id of [query3Id, 'missing']) {
      await assert.rejects(service.get(id, { user: user1 }), {
        name: 'NotFound',
        message: `Search query '${id}' not found`,
      })
    }
  })

  it('patches only metadata of an owned record', async () => {
    const updated = await service.patch(query1Id, { name: 'Renamed', countItems: '42' }, { user: user1 })
    assert.equal(updated.name, 'Renamed')
    assert.equal(updated.countItems, 42)
    assert.equal(updated.description, 'Description 1')
    assert.equal(updated.data, query1Data)
    assert.ok(updated.lastModifiedDate.getTime() > date.getTime())
    const saved = await model.unscoped().findByPk(query1Id)
    assert.equal(saved?.name, 'Renamed')
    assert.equal(saved?.creatorId, 1)
  })

  it('rejects unauthorized patches without modifying fields', async () => {
    await assert.rejects(service.patch(query3Id, { name: 'Hacked' }, { user: user1 }), {
      name: 'NotFound',
      message: `Search query '${query3Id}' not found`,
    })
    await assert.rejects(service.patch(null, { name: 'Hacked' }, { user: user1 }), MethodNotAllowed)
    assert.equal((await model.unscoped().findByPk(query1Id))?.name, 'First')
    assert.equal((await model.unscoped().findByPk(query3Id))?.name, 'Third')
  })

  it('only writes allowed fields even when called directly with extra properties', async () => {
    const patch = { name: 'Renamed', creatorId: 2, data: 'different' }
    await service.patch(query1Id, patch, { user: user1 })
    const saved = await model.unscoped().findByPk(query1Id)
    assert.equal(saved?.name, 'Renamed')
    assert.equal(saved?.creatorId, 1)
    assert.equal(saved?.data, query1Data)
  })

  it('allows duplicate names on patch', async () => {
    assert.equal((await service.patch(query1Id, { name: 'Second' }, { user: user1 })).name, 'Second')
    assert.equal((await model.unscoped().findByPk(query1Id))?.name, 'Second')
  })

  it('removes only an owned record and preserves the removal envelope', async () => {
    await assert.rejects(service.remove(query3Id, { user: user1 }), {
      name: 'NotFound',
      message: `Search query '${query3Id}' not found`,
    })
    assert.ok(await model.unscoped().findByPk(query3Id))
    assert.deepEqual(await service.remove(query1Id, { user: user1 }), { params: { id: query1Id }, removed: 1 })
    await assert.rejects(service.remove(query1Id, { user: user1 }), NotFound)
    await assert.rejects(service.remove(null, { user: user1 }), MethodNotAllowed)
  })

  it('requires an authenticated user for every method', async () => {
    const error = { name: 'NotAuthenticated', message: 'Authenticated user is required' }
    await assert.rejects(service.find(), error)
    await assert.rejects(service.get(query1Id), error)
    await assert.rejects(
      service.create({ name: 'New', description: 'Description', data: 'data', countItems: 0 }),
      error
    )
    await assert.rejects(service.patch(query1Id, { name: 'New' }), error)
    await assert.rejects(service.remove(query1Id), NotAuthenticated)
  })
})
