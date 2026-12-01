import { strict as assert } from 'assert'
import { DataTypes } from 'sequelize'
import SearchQuery, { SearchQueryValue, createSearchQueryId } from '@/models/search-queries.model.js'
import CollectableItem from '@/models/collectable-items.model.js'
import { setupTestApp, withDatabase } from '../../helpers/app.js'

const userUid = 'local-user1'
const queryId = createSearchQueryId(userUid, 'data')

describe('SearchQuery model', () => {
  let testApp: ReturnType<typeof setupTestApp<[ReturnType<typeof withDatabase>]>>
  let model: typeof SearchQuery

  before(async () => {
    testApp = setupTestApp(withDatabase())
    model = SearchQuery.initialize(testApp.sequelize)
    await testApp.sequelize.sync({ force: true })
    await testApp.sequelize
      .getQueryInterface()
      .addColumn('search_queries', 'hash', { type: DataTypes.STRING, defaultValue: 'old-hash' })
  })

  after(async () => {
    await testApp.teardown()
  })

  beforeEach(async () => {
    await testApp.sequelize.truncate({ cascade: true })
    await testApp.sequelize
      .getQueryInterface()
      .bulkInsert('auth_user', [{ id: 1, username: 'user1', email: 'user1@example.com', password: 'secret' }])
    await testApp.sequelize.getQueryInterface().bulkInsert('profiles', [{ id: 1, user_id: 1, uid: userUid }])
  })

  it('maps the existing table and foreign key without extra attributes', () => {
    assert.equal(model.tableName, 'search_queries')
    assert.equal(model.primaryKeyAttribute, 'id')
    assert.equal(model.rawAttributes.creatorId.field, 'creator_id')
    assert.equal(model.rawAttributes.creationDate.field, 'date_created')
    assert.equal(model.rawAttributes.lastModifiedDate.field, 'date_last_modified')
    assert.equal(model.rawAttributes.countItems.field, 'count_items')
    assert.equal(model.rawAttributes.name.unique, undefined)
    assert.equal(model.rawAttributes.name.allowNull, true)
    assert.equal(model.rawAttributes.description.allowNull, true)
    assert.equal(model.rawAttributes.data.allowNull, true)
    assert.equal(model.rawAttributes.countItems.allowNull, false)
    assert.equal(model.rawAttributes.creationDate.allowNull, false)
    assert.equal(model.rawAttributes.lastModifiedDate.allowNull, false)
    assert.equal(model.rawAttributes.creatorId.allowNull, false)
    assert.equal(model.associations.creator.foreignKey, 'creatorId')
    assert.equal(model.rawAttributes.creator_id, undefined)
    assert.equal(model.rawAttributes.hash, undefined)
    assert.equal(model.rawAttributes.createdAt, undefined)
    assert.equal(SearchQuery.initialize(testApp.sequelize), model)
  })

  it('generates stable legacy IDs and retains value-object defaults', () => {
    assert.equal(createSearchQueryId('local-user1', 'abc'), 'local-user1-900150983cd24fb0d6963f7d28e17f72')
    assert.notEqual(createSearchQueryId('local-user1', 'abc'), createSearchQueryId('local-user2', 'abc'))
    assert.notEqual(createSearchQueryId('local-user1', 'abc'), createSearchQueryId('local-user1', 'abcd'))
    const value = new SearchQueryValue({ data: 'abc', creator: { uid: 'local-user1' } })
    assert.equal(value.id, createSearchQueryId('local-user1', 'abc'))
    assert.equal(value.countItems, -1)
    assert.equal(new SearchQueryValue({ id: 'existing', data: 'abc' }).id, 'existing')
  })

  it('persists mapped fields, defaults, association, and leaves hash unchanged', async () => {
    const created = await model.create({
      id: queryId,
      name: 'Query 1',
      description: 'Description',
      data: 'data',
      creatorId: 1,
    })
    assert.equal(created.countItems, 0)
    const record = await model.findByPk(queryId)
    assert.ok(record)
    assert.equal(record.creator?.toJSON().uid, 'local-user1')
    assert.ok(record.creationDate instanceof Date)
    await record.update({ name: 'Changed' })
    const [rows] = await testApp.sequelize.query('SELECT hash FROM search_queries WHERE id = :id', {
      replacements: { id: queryId },
    })
    assert.deepEqual(rows, [{ hash: 'old-hash' }])
    const unloaded = await model.unscoped().findByPk(queryId)
    assert.equal(unloaded?.creator, undefined)
  })

  it('allows duplicate names and stores long or null text', async () => {
    await model.create({ id: queryId, name: 'Same', description: 'Description', data: 'data', creatorId: 1 })
    const text = 'x'.repeat(2048)
    const longQueryId = createSearchQueryId(userUid, text)
    const nullQueryId = createSearchQueryId(userUid, '')
    await model.create({ id: longQueryId, name: 'Same', description: text, data: text, creatorId: 1 })
    await model.create({ id: nullQueryId, name: null, description: null, data: null, creatorId: 1 })
    assert.equal((await model.findByPk(longQueryId))?.data, text)
    assert.equal((await model.findByPk(nullQueryId))?.description, null)
  })

  it('cascades deletion from the creator in SQLite', async () => {
    await model.create({ id: queryId, name: 'Saved', description: 'Description', data: 'data', creatorId: 1 })
    await testApp.sequelize.getQueryInterface().bulkDelete('profiles', { user_id: 1 })
    await testApp.sequelize.getQueryInterface().bulkDelete('auth_user', { id: 1 })
    assert.equal(await model.unscoped().findByPk(queryId), null)
  })
})

describe('SearchQuery collectable-item compatibility', () => {
  for (const initializeCollectableFirst of [true, false]) {
    it(`keeps the association when collectable initializes ${initializeCollectableFirst ? 'first' : 'second'}`, async () => {
      const testApp = setupTestApp(withDatabase())
      try {
        if (!initializeCollectableFirst) SearchQuery.initialize(testApp.sequelize)
        const collectable = CollectableItem.sequelize(testApp.sequelize)
        const model = SearchQuery.initialize(testApp.sequelize)
        assert.equal(collectable.associations.searchquery.target, model)
        assert.equal(collectable.associations.searchquery.foreignKey, 'search_query_id')
        const item = new CollectableItem({ searchQuery: { id: queryId, name: 'Saved', data: 'data' } })
        assert.ok(item.searchQuery instanceof SearchQueryValue)
        assert.equal(item.searchQuery.id, queryId)
        await testApp.sequelize.sync({ force: true })
      } finally {
        await testApp.teardown()
      }
    })
  }
})
