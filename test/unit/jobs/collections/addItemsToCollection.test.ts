import { createJobHandler } from '@/jobs/collections/addQueryResultItemsToCollection.js'
import { createJobHandler as createAddItemsJobHandler } from '@/jobs/collections/addItemsToCollection.js'
import { BadRequest } from '@feathersjs/errors'
import { UnrecoverableError } from 'bullmq'
import { strict as assert } from 'assert'
import { addItemsToCollection } from '@/jobs/collections/addItemsToCollection.js'
import { setupTestApp, withSolr, type TestAppFeature } from '../../../helpers/app.js'
import { SolrNamespaces } from '@/solr.js'

const withCollectionsStatus =
  (status?: string): TestAppFeature =>
  ctx => {
    ctx.serviceHandlers['collections'] = () => ({
      withLockedCollection: async (_id: string, _userId: string, write: (row: { status: string }) => Promise<void>) => {
        if (!status) throw new Error('Collection not found')
        await write({ status })
      },
    })
  }

const setupJobApp = (status?: string) => setupTestApp(withSolr(), withCollectionsStatus(status))

describe('addItemsToCollection job', () => {
  const jobData = {
    userId: '1',
    collectionId: 'coll1',
    itemIds: ['ci1', 'ci2'],
  }

  const captureBulkUpdates = async (testApp: ReturnType<typeof setupJobApp>) => {
    const requests: { namespace: string; request: Record<string, any>; commit: boolean }[] = []
    ;(testApp.mockSolr as any).sendBulkUpdateRequest = async (
      namespace: string,
      request: Record<string, any>,
      commit: boolean
    ) => {
      requests.push({ namespace, request, commit })
      return {}
    }
    return requests
  }

  it('writes items as public when the collection status is PUB', async () => {
    const testApp = setupJobApp('PUB')
    const requests = await captureBulkUpdates(testApp)

    await addItemsToCollection(testApp.app, jobData)

    assert.strictEqual(requests.length, 1)
    assert.strictEqual(requests[0].namespace, SolrNamespaces.CollectionItems)
    assert.strictEqual(requests[0].commit, true)
    assert.deepStrictEqual(requests[0].request.add, [
      { id: '1_coll1|ci1', ci_id_s: 'ci1', col_id_s: '1_coll1', vis_s: 'pub' },
      { id: '1_coll1|ci2', ci_id_s: 'ci2', col_id_s: '1_coll1', vis_s: 'pub' },
    ])
    await testApp.teardown()
  })

  it('writes items as public when the collection status is SHA', async () => {
    const testApp = setupJobApp('SHA')
    const requests = await captureBulkUpdates(testApp)

    await addItemsToCollection(testApp.app, jobData)

    assert.ok(requests[0].request.add.every((item: any) => item.vis_s === 'pub'))
    await testApp.teardown()
  })

  it('writes items as private when the collection status is PRI', async () => {
    const testApp = setupJobApp('PRI')
    const requests = await captureBulkUpdates(testApp)

    await addItemsToCollection(testApp.app, jobData)

    assert.ok(requests[0].request.add.every((item: any) => item.vis_s === 'pri'))
    await testApp.teardown()
  })

  it('does not write when the collection is missing', async () => {
    const testApp = setupJobApp(undefined)
    const requests = await captureBulkUpdates(testApp)

    await assert.rejects(addItemsToCollection(testApp.app, jobData), /Collection not found/)
    assert.equal(requests.length, 0)
    await testApp.teardown()
  })

  const ids = (count: number) => Array.from({ length: count }, (_, i) => String(i))
  const runQuery = (testApp: ReturnType<typeof setupJobApp>) => {
    const handler = createJobHandler(testApp.app)
    return handler({
      id: '1',
      name: 'addQueryResultItemsToCollection',
      data: { userId: '1', collectionId: 'coll1', filters: [], solrNamespace: 'search', queryLimit: 100000 },
    })
  }

  for (const count of [49999, 50000, 50001]) {
    it(`checks all ${count} search matches before writing any page`, async () => {
      const testApp = setupJobApp('PRI')
      const requests = await captureBulkUpdates(testApp)
      const expected = ids(count)
      testApp.mockSolr.select = async (namespace, { body }) => {
        if (namespace === SolrNamespaces.CollectionItems) return { response: { numFound: 0, docs: [] } }
        const offset = Number(body.params.cursorMark) || 0
        return {
          response: { numFound: count, docs: expected.slice(offset, offset + body.limit).map(id => ({ id })) },
          nextCursorMark: String(offset + body.limit),
        }
      }
      if (count > 50000) await assert.rejects(runQuery(testApp), /50,000/)
      else await runQuery(testApp)
      assert.deepEqual(
        requests.flatMap(r => r.request.add.map((d: { ci_id_s: string }) => d.ci_id_s)),
        count > 50000 ? [] : expected
      )
      await testApp.teardown()
    })
  }

  it('allows overlap and repeated IDs, rejects overflow before removals, and accepts a replacement', async () => {
    const testApp = setupJobApp('PRI')
    const requests = await captureBulkUpdates(testApp)
    const existing = ids(49999).map(ci_id_s => ({ ci_id_s }))
    testApp.mockSolr.select = async (_, { body }) => ({
      response: { numFound: existing.length, docs: body.limit ? existing : [] },
    })
    await addItemsToCollection(testApp.app, { ...jobData, itemIds: ['0', 'new', 'new'] })
    assert.deepEqual(
      requests[0].request.add.map((d: { ci_id_s: string }) => d.ci_id_s),
      ['0', 'new']
    )
    existing.push({ ci_id_s: 'new' })
    await assert.rejects(addItemsToCollection(testApp.app, jobData, ['0']), /50,000/)
    assert.equal(requests.length, 1)
    await addItemsToCollection(testApp.app, { ...jobData, itemIds: ['ci1'] }, ['0'])
    assert.deepEqual(requests[1].request.delete, ['1_coll1|0'])
    assert.equal(requests[2].request.add[0].ci_id_s, 'ci1')
    await testApp.teardown()
  })

  it('rejects an entire multi-page search when only the first page would fit', async () => {
    const testApp = setupJobApp('PRI')
    const requests = await captureBulkUpdates(testApp)
    const existing = ids(49000).map(ci_id_s => ({ ci_id_s }))
    testApp.mockSolr.select = async (namespace, { body }) => {
      if (namespace === SolrNamespaces.CollectionItems)
        return { response: { numFound: existing.length, docs: body.limit ? existing : [] } }
      const offset = Number(body.params.cursorMark) || 0
      return {
        response: {
          numFound: 1001,
          docs: ids(Math.min(body.limit, 1001 - offset)).map(i => ({ id: 'new' + (offset + Number(i)) })),
        },
        nextCursorMark: '1000',
      }
    }
    await assert.rejects(runQuery(testApp), /50,000/)
    assert.equal(requests.length, 0)
    await testApp.teardown()
  })

  it('fails a job over the limit without retries, but keeps retries for other errors', async () => {
    const isFinal = (error: Error) => error instanceof UnrecoverableError && /50,000/.test(error.message)
    const isRetried = (error: Error) => !(error instanceof UnrecoverableError)
    const testApp = setupJobApp('PRI')
    const requests = await captureBulkUpdates(testApp)
    const runItems = () => createAddItemsJobHandler(testApp.app)({ id: '1', name: 'add', data: jobData } as any)

    const existing = ids(49999).map(ci_id_s => ({ ci_id_s }))
    testApp.mockSolr.select = async (namespace, { body }) =>
      namespace === SolrNamespaces.CollectionItems
        ? { response: { numFound: existing.length, docs: body.limit ? existing : [] } }
        : { response: { numFound: 2, docs: [{ id: 'new1' }, { id: 'new2' }] } }
    // the search alone fits, but the collection would become too full
    await assert.rejects(runQuery(testApp), isFinal)
    await assert.rejects(runItems(), isFinal)
    // the API answers with a normal client error
    await assert.rejects(addItemsToCollection(testApp.app, jobData), BadRequest)

    testApp.mockSolr.select = async () => {
      throw new Error('Solr is not available')
    }
    await assert.rejects(runQuery(testApp), isRetried)
    await assert.rejects(runItems(), isRetried)
    assert.equal(requests.length, 0)
    await testApp.teardown()
  })

  it('fails closed on an incomplete cursor response', async () => {
    const testApp = setupJobApp('PRI')
    const requests = await captureBulkUpdates(testApp)
    testApp.mockSolr.select = async () => ({ response: { numFound: 2, docs: [{ id: 'one' }] } })
    await assert.rejects(runQuery(testApp), /Incomplete search/)
    assert.equal(requests.length, 0)
    await testApp.teardown()
  })
})
