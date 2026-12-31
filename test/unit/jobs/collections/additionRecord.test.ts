import { strict as assert } from 'assert'
import { NotFound } from '@feathersjs/errors'
import hooks from '@/services/collectable-items/collectable-items.hooks.js'
import { createJobHandler } from '@/jobs/collections/addQueryResultItemsToCollection.js'
import DBJob from '@/models/jobs.model.js'
import User from '@/models/users.model.js'
import { CollectableItemsService } from '@/services/collectable-items/collectable-items.class.js'
import { SolrNamespaces } from '@/solr.js'
import { setupTestApp, withDatabase, withQueueService, withSolr, type TestAppFeature } from '../../../helpers/app.js'

const user = { id: 1, uid: 'local-user1' } as any
const filters = [{ type: 'string', q: 'cholera' }] as any

describe('outcome of adding search results to a collection', () => {
  const setup = (logs: any[]) => {
    const services: TestAppFeature = ctx => {
      const collection = { id: 'coll1', name: 'Cholera', description: null, status: 'PRI' }
      ctx.serviceHandlers['collections'] = () => ({
        getInternal: async (id: string, userId: string) => (id === 'coll1' && userId === '1' ? collection : undefined),
        withLockedCollection: async (_id: string, _userId: string, write: (row: any) => Promise<void>) =>
          write(collection),
      })
      ctx.serviceHandlers['logs'] = () => ({ create: async (data: any) => logs.push(data) })
    }
    return setupTestApp(withDatabase(), withSolr(), withQueueService(), services)
  }

  let testApp: ReturnType<typeof setup>
  let logs: any[]
  let collected: Set<string>
  let matches: string[]
  /** Number of write requests that succeed before Solr fails. */
  let writesBeforeFailure: number

  beforeEach(async () => {
    logs = []
    collected = new Set()
    matches = ['a', 'b', 'c']
    writesBeforeFailure = Infinity
    testApp = setup(logs)
    DBJob.initialize(testApp.sequelize)
    await testApp.sequelize.sync({ force: true })
    await User.sequelize(testApp.sequelize).create({
      id: 1,
      uid: 'local-user1',
      username: 'user1',
      firstname: 'Jane',
      lastname: 'Doe',
      email: 'user1@example.com',
      password: 'x',
    } as any)
    testApp.mockSolr.select = async (namespace, { body }) => {
      if (namespace === SolrNamespaces.CollectionItems) {
        const ids: string[] | undefined = body.params.itemIds?.split(',')
        const found = ids ? ids.filter(id => collected.has(id)) : [...collected]
        return { response: { numFound: found.length, docs: body.limit ? found.map(ci_id_s => ({ ci_id_s })) : [] } }
      }
      const offset = Number(body.params.cursorMark) || 0
      const docs = matches.slice(offset, offset + body.limit).map(id => ({ id }))
      return { response: { numFound: matches.length, docs }, nextCursorMark: String(offset + body.limit) }
    }
    ;(testApp.mockSolr as any).sendBulkUpdateRequest = async (_: string, { add }: { add: { ci_id_s: string }[] }) => {
      if (writesBeforeFailure-- <= 0) throw new Error('Solr is not available')
      for (const { ci_id_s } of add) collected.add(ci_id_s)
    }
  })

  afterEach(async () => testApp.teardown())

  const submit = async () => {
    const service = new CollectableItemsService(testApp.app)
    return await service.create({ namespace: 'search', filters }, { user, route: { collection_id: 'coll1' } })
  }
  const run = async (attemptsMade = 0) => {
    const { data } = testApp.queueServiceCalls.at(-1)!
    await createJobHandler(testApp.app)({
      id: '1',
      name: 'add',
      data: data as any,
      attemptsMade,
      opts: { attempts: 5 },
    } as any)
  }
  const getRecord = async () => (await DBJob.findOne({ order: [['id', 'DESC']] }))!

  it('returns a running job, then reports the number of new items', async () => {
    collected.add('a')
    const { job } = (await submit()) as any
    assert.equal(job.type, 'BCQ')
    assert.equal(job.status, 'RUN')
    assert.deepEqual(job.extra, { collection: { id: 'coll1', name: 'Cholera', description: '' }, total: 3 })
    assert.equal(logs.length, 0)

    await run()
    const record = await getRecord()
    assert.equal(record.status, 'DON')
    assert.equal(record.extra?.added, 2)
    assert.equal(logs.length, 1)
    assert.equal(logs[0].to, 'local-user1')
    assert.equal(logs[0].job.id, job.id)
    assert.equal(logs[0].job.status, 'DON')
    assert.equal(logs[0].job.extra.added, 2)
  })

  it('reports a rejection when the collection would become too full', async () => {
    collected = new Set(Array.from({ length: 49998 }, (_, i) => `old${i}`))
    await submit()
    await assert.rejects(run(), /50,000/)
    const record = await getRecord()
    assert.equal(record.status, 'ERR')
    assert.match(String(record.extra?.message), /^No items were added.*50,000/)
    assert.equal(record.extra?.added, undefined)
    assert.equal(logs[0].job.status, 'ERR')
    assert.equal(collected.size, 49998)
  })

  it('reports a technical failure only after the last attempt', async () => {
    matches = Array.from({ length: 1500 }, (_, i) => `new${i}`)
    writesBeforeFailure = 1
    await submit()
    await assert.rejects(run(0), /Solr is not available/)
    assert.equal((await getRecord()).status, 'RUN')
    assert.equal(logs.length, 0)

    await assert.rejects(run(4), /Solr is not available/)
    const record = await getRecord()
    assert.equal(record.status, 'ERR')
    assert.match(String(record.extra?.message), /^Not all items were added/)
    assert.equal(logs.length, 1)
  })

  it('counts the items of an interrupted attempt as new', async () => {
    matches = Array.from({ length: 1500 }, (_, i) => `new${i}`)
    writesBeforeFailure = 1
    await submit()
    await assert.rejects(run(0))
    assert.equal(collected.size, 1000)
    writesBeforeFailure = Infinity
    await run(1)
    const record = await getRecord()
    assert.equal(record.status, 'DON')
    assert.equal(record.extra?.added, 1500)
  })

  it('creates no job for an oversized search or an unknown collection', async () => {
    const service = new CollectableItemsService(testApp.app)
    await assert.rejects(
      service.create({ namespace: 'search', filters }, { user, route: { collection_id: 'other' } }),
      NotFound
    )
    matches = Array.from({ length: 50001 }, (_, i) => `new${i}`)
    await assert.rejects(submit(), /50,000/)
    assert.equal(await DBJob.count(), 0)
    assert.equal(testApp.queueServiceCalls.length, 0)
  })

  it('still runs jobs that were queued without a record', async () => {
    await createJobHandler(testApp.app)({
      id: '1',
      name: 'addQueryResultItemsToCollection',
      data: { userId: '1', collectionId: 'coll1', solrNamespace: 'search', filters },
    })
    assert.equal(collected.size, 3)
    assert.equal(logs.length, 0)
  })

  it('returns the job to the Web App and nothing to the public API', () => {
    const [respond] = (hooks as any).after.create as ((context: any) => void)[]
    for (const isPublicApi of [true, false]) {
      const context = { http: {} as any, result: { job: {} } as unknown, app: { get: () => isPublicApi } }
      respond(context)
      assert.equal(context.http.status, 202)
      assert.deepEqual(context.result, isPublicApi ? '' : { job: {} })
    }
  })
})
