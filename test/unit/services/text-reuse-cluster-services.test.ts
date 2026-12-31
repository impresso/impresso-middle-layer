import { strict as assert } from 'assert'
import { TextReuseClusters } from '@/services/text-reuse-clusters/text-reuse-clusters.class.js'
import clustersHooks from '@/services/text-reuse-clusters/text-reuse-clusters.hooks.js'
import { TextReuseClusterPassages } from '@/services/text-reuse-cluster-passages/text-reuse-cluster-passages.class.js'
import passagesHooks from '@/services/text-reuse-cluster-passages/text-reuse-cluster-passages.hooks.js'
import { TextReuseConnectedClusters } from '@/services/text-reuse-connected-clusters/text-reuse-connected-clusters.class.js'
import connectedHooks from '@/services/text-reuse-connected-clusters/text-reuse-connected-clusters.hooks.js'
import { ArticlesTextReusePassages } from '@/services/articles-text-reuse-passages/articles-text-reuse-passages.class.js'
import { setupTestApp, withConfig, withFeathersApp, withSolr, type TestAppFeature } from '../../helpers/app.js'

const Restricted = 0b10 // not available to guests
const Open = 0b1

const passageDoc = (clusterId: string, rights: number) => ({
  id: `${clusterId}-p`,
  cluster_id_s: clusterId,
  ci_id_s: 'GDL-1938-05-13-a-i0042',
  beg_offset_i: 1,
  end_offset_i: 9,
  content_txt_fr: 'secret text',
  title_txt_fr: 'secret title',
  meta_journal_s: 'GDL',
  meta_date_dt: '1938-05-13T00:00:00Z',
  page_nb_is: [4],
  rights_bm_explore_l: rights,
})

const clusterDoc = (id: string) => ({
  id,
  lex_overlap_d: 50,
  cluster_size_l: 2,
  min_date_dt: '1940-04-16T00:00:00Z',
  max_date_dt: '1942-09-23T00:00:00Z',
})

const respond = (namespace: string, body: Record<string, any>) => {
  if (body.facet?.connectedClusters) {
    return { facets: { connectedClusters: { numBuckets: 2, buckets: [{ val: 'c1' }, { val: 'c2' }] } } }
  }
  if (body.facet?.date) {
    const buckets = [
      { val: '1940-04-01T00:00:00Z', count: 2 },
      { val: '1940-05-01T00:00:00Z', count: 0 },
      { val: '1942-09-01T00:00:00Z', count: 1 },
    ]
    return { facets: { count: 3, date: { buckets } } }
  }
  const docs =
    namespace === 'tr_clusters'
      ? [clusterDoc('c1'), clusterDoc('c2')]
      : [passageDoc('c1', Restricted), passageDoc('c2', Open)]
  // like Solr, only return the requested fields
  const fields = body.fields?.split(',')
  const pick = (doc: Record<string, any>) =>
    fields ? Object.fromEntries(Object.entries(doc).filter(([key]) => fields.includes(key))) : doc
  return { response: { numFound: 2, start: 0, docs: docs.map(pick) } }
}

/** Requested by the connected clusters service, which does not use it in these tests. */
const withTextReuseClusters = (): TestAppFeature => ctx => {
  ctx.serviceHandlers['text-reuse-clusters'] = () => ({})
}

const setup = () => {
  const testApp = setupTestApp(
    withSolr(),
    withConfig('images', { rewriteRules: [] }),
    withConfig('sequelizeClient', { query: async () => [], QueryTypes: { SELECT: 'SELECT' } }),
    withTextReuseClusters(),
    withFeathersApp()
  )
  const { mockSolr } = testApp
  const requests: { namespace: string; body: Record<string, any> }[] = []
  Object.assign(mockSolr.namespaces, { TextReuseClusters: 'tr_clusters' })
  // the stub added by `ensureServiceIsFeathersCompatible`
  Object.assign(mockSolr, { get() {} })
  // the redaction hooks read this from the app they run in
  testApp.feathersApp.set('images', testApp.app.get('images'))
  mockSolr.select = async (namespace, { body }) => {
    requests.push({ namespace, body })
    return respond(namespace, body)
  }
  return { app: testApp.app, feathersApp: testApp.feathersApp, requests }
}

// Only the response hooks: authentication and rate limiting need the full app.
const register = (feathersApp: any, name: string, service: any, hooks: any) => {
  feathersApp.use(name, service)
  feathersApp.service(name).hooks({ after: hooks.after })
  return feathersApp.service(name)
}

describe('Text reuse cluster services', () => {
  it('returns cluster passages and redacts those the user may not explore', async () => {
    const { app, feathersApp } = setup()
    const service = register(feathersApp, 'p', new TextReuseClusterPassages({}, app), passagesHooks)
    const { passages, info } = await service.find({ query: { clusterId: 'c1' } })

    assert.equal(info.total, 2)
    assert.deepEqual(
      passages.map((p: any) => p.passage.id),
      ['c1-p', 'c2-p']
    )
    assert.notEqual(passages[0].passage.content, 'secret text')
    assert.notEqual(passages[0].passage.title, 'secret title')
    assert.equal(passages[1].passage.content, 'secret text')
    assert.equal(passages[1].passage.title, 'secret title')
  })

  it('returns connected clusters with redacted samples', async () => {
    const { app, feathersApp } = setup()
    const service = register(feathersApp, 'cc', new TextReuseConnectedClusters(app), connectedHooks)
    const { clusters, total } = await service.find({ query: { clusterId: 'c0' } })

    assert.equal(total, 2)
    assert.deepEqual(
      clusters.map((c: any) => c.cluster.id),
      ['c1', 'c2']
    )
    assert.notEqual(clusters[0].textSample, 'secret text')
    assert.equal(clusters[1].textSample, 'secret text')
  })

  it('finds clusters in the web app with redacted samples', async () => {
    const { app, feathersApp } = setup()
    const service = register(feathersApp, 'c', new TextReuseClusters(app), clustersHooks)
    const { clusters } = await service.find({ query: { text: 'x' }, sanitized: { filters: [] } })

    assert.equal(clusters.length, 2)
    assert.notEqual(clusters[0].textSample, 'secret text')
    assert.equal(clusters[1].textSample, 'secret text')
  })

  it('returns month buckets for clusters spanning between a month and three years', async () => {
    const { app, feathersApp, requests } = setup()
    const service = register(feathersApp, 'c', new TextReuseClusters(app), clustersHooks)
    const { details } = await service.get('c1', { query: { include_details: true } })

    const { date } = requests.find(({ body }) => body.facet?.date)!.body.facet
    assert.equal(date.type, 'range')
    assert.equal(date.field, 'meta_date_dt')
    assert.equal(date.start, '1940-04-01T00:00:00Z')
    assert.equal(date.end, '1942-09-23T23:59:59Z')
    assert.equal(date.gap, '+1MONTH')

    assert.equal(details.resolution, 'month')
    const { buckets } = details.facets.find((f: any) => f.type === 'date')
    assert.deepEqual(
      buckets.map(({ val, count }: any) => [val, count]),
      [
        ['1940-04', 2],
        ['1942-09', 1],
      ]
    )
  })

  it('returns article passages with the details of their clusters', async () => {
    const { app } = setup()
    const service = new ArticlesTextReusePassages({}, app)
    const { passages } = await service.find({ route: { articleId: 'GDL-1938-05-13-a-i0042' } })

    assert.deepEqual(
      passages.map(({ clusterId, clusterSize }: any) => [clusterId, clusterSize]),
      [
        ['c1', 2],
        ['c2', 2],
      ]
    )
  })
})
