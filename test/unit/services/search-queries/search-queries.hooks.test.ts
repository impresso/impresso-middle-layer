import { strict as assert } from 'assert'
import { AuthenticationService } from '@feathersjs/authentication'
import { feathers, getServiceOptions } from '@feathersjs/feathers'
import type { SlimUser } from '@/authentication.js'
import type { AppServices, ImpressoApplication } from '@/types.js'
import type { Configuration } from '@/configuration.js'
import initialize from '@/services/search-queries/search-queries.service.js'
import { setupTestApp, withDatabase } from '../../../helpers/app.js'

const user: SlimUser = { id: 1, uid: 'local-user1', isStaff: false, bitmap: 0n, groups: [] }
const params = { user, authenticated: true }

describe('search-queries registration and hooks', () => {
  let testApp: ReturnType<typeof setupTestApp<[ReturnType<typeof withDatabase>]>>
  let app: ImpressoApplication

  before(async () => {
    testApp = setupTestApp(withDatabase())
    // Hook execution needs a real Feathers application; its only external dependency
    // is the SQLite client provided by the shared test helper.
    app = feathers<AppServices & Record<string, unknown>, Configuration>()
    app.set('sequelizeClient', testApp.sequelize)
    const authentication = new AuthenticationService(app, 'authentication', { secret: 'test-secret' })
    app.use('authentication', authentication)
    initialize(app)
    await testApp.sequelize.sync({ force: true })
    await testApp.sequelize
      .getQueryInterface()
      .bulkInsert('auth_user', [{ id: 1, username: 'user1', email: 'user1@example.com', password: 'secret' }])
    await testApp.sequelize.getQueryInterface().bulkInsert('profiles', [{ id: 1, user_id: 1, uid: user.uid }])
  })

  after(async () => {
    await testApp.teardown()
  })

  it('exposes the intended methods and rejects unauthenticated external requests', async () => {
    const service = app.service('search-queries')
    assert.deepEqual(getServiceOptions(service).methods, ['find', 'get', 'create', 'patch', 'remove'])
    await assert.rejects(service.find({ provider: 'rest', query: {} }), {
      name: 'NotAuthenticated',
      message: 'Not authenticated',
    })
  })

  it('validates create payloads, including integer and string counts', async () => {
    const service = app.service('search-queries')
    await assert.rejects(service.create({ name: 'Missing fields' }, params), { name: 'BadRequest' })
    await assert.rejects(
      service.create(
        { name: 'Invalid', description: 'Description', data: 'data', countItems: 1, creatorId: 2 },
        params
      ),
      { name: 'BadRequest' }
    )
    const first = await service.create(
      { name: 'First', description: 'Description', data: 'data1', countItems: 1 },
      params
    )
    const second = await service.create(
      { name: 'Second', description: 'Description', data: 'data2', countItems: '2' },
      params
    )
    assert.equal(first.countItems, 1)
    assert.equal(second.countItems, 2)
    for (const countItems of [-1, 4294967296, '-1', '4294967296']) {
      await assert.rejects(
        service.create({ name: 'Invalid count', description: 'Description', data: 'invalid', countItems }, params),
        { name: 'BadRequest' }
      )
    }
  })

  it('validates patch payloads and protects immutable fields', async () => {
    const service = app.service('search-queries')
    const created = await service.create(
      { name: 'Patch target', description: 'Description', data: 'target', countItems: 0 },
      params
    )
    await assert.rejects(service.patch(created.id, {}, params), { name: 'BadRequest' })
    await assert.rejects(service.patch(created.id, { data: 'different' }, params), { name: 'BadRequest' })
    await assert.rejects(service.patch(created.id, { creatorId: 2 }, params), { name: 'BadRequest' })
    await assert.rejects(service.patch(created.id, { name: 'Hacked', creatorId: 2 }, params), { name: 'BadRequest' })
    await assert.rejects(service.patch(created.id, { countItems: -1 }, params), { name: 'BadRequest' })
    const unchanged = await service.get(created.id, params)
    assert.equal(unchanged.name, 'Patch target')
    assert.equal(unchanged.data, 'target')
    assert.equal(
      (await service.patch(created.id, { description: 'New description' }, params)).description,
      'New description'
    )
  })

  it('normalizes default pagination, page, skip, and the limit cap', async () => {
    const service = app.service('search-queries')
    const defaults = await service.find({ ...params, query: {} })
    assert.equal(defaults.pagination.limit, 10)
    assert.equal(defaults.pagination.offset, 0)
    const page = await service.find({ ...params, query: { limit: '2', page: '2' } })
    assert.equal(page.pagination.limit, 2)
    assert.equal(page.pagination.offset, 2)
    const skip = await service.find({ ...params, query: { limit: '2000', skip: '3' } })
    assert.equal(skip.pagination.limit, 1000)
    assert.equal(skip.pagination.offset, 3)
    const offset = await service.find({ ...params, query: { limit: '1', offset: '1' } })
    assert.equal(offset.pagination.limit, 1)
    assert.equal(offset.pagination.offset, 1)
  })

  it('passes description search and ordering through the hook chain', async () => {
    const service = app.service('search-queries')
    await service.create(
      { name: 'Find alpha', description: 'Distinctive archive description', data: 'find-data-1', countItems: 0 },
      params
    )
    await service.create(
      { name: 'Find zulu', description: 'Another archive description', data: 'find-data-2', countItems: 0 },
      params
    )
    const result = await service.find({
      ...params,
      query: { term: 'ARCHIVE description', order_by: '-name', limit: '1' },
    })
    assert.equal(result.pagination.total, 2)
    assert.equal(result.data[0].name, 'Find zulu')
    assert.equal(result.pagination.limit, 1)
    assert.equal((await service.find({ ...params, query: { term: 'no matching description' } })).pagination.total, 0)
  })

  it('rejects invalid search terms', async () => {
    const service = app.service('search-queries')
    for (const query of [{ term: ['one', 'two'] }, { term: 'x'.repeat(201) }]) {
      await assert.rejects(service.find({ ...params, query }), { name: 'BadRequest' })
    }
  })

  it('falls back to the default ordering for unsupported order_by values', async () => {
    const service = app.service('search-queries')
    const ids = (result: { data: { id: string }[] }) => result.data.map(row => row.id)
    const expected = ids(await service.find({ ...params, query: { order_by: '-lastModifiedDate' } }))
    for (const order_by of ['date', 'name; DROP TABLE search_queries', ['name', '-name']]) {
      assert.deepEqual(ids(await service.find({ ...params, query: { order_by } })), expected)
    }
  })
})
