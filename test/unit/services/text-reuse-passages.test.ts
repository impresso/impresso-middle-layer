import { strict as assert } from 'assert'
import type { Filter } from 'impresso-jscommons'
import { TextReusePassages } from '@/services/text-reuse-passages/text-reuse-passages.class.js'
import { setupTestApp, withSolr } from '../../helpers/app.js'

const passage = (id: string, clusterId: string) => ({ id, cluster_id_s: clusterId, ci_id_s: id })

const buildService = (respond: (body: Record<string, any>) => Record<string, any>) => {
  const { app, mockSolr } = setupTestApp(withSolr())
  const requests: Record<string, any>[] = []
  mockSolr.select = async (_namespace, { body }) => {
    requests.push(body)
    return respond(body)
  }
  return { service: new TextReusePassages(app), requests }
}

/** Solr answers for a grouped search: one request for the groups, one for their number. */
const groupedResponse = (clusterIds: string[], count: number) => (body: Record<string, any>) =>
  body.params?.group
    ? {
        grouped: {
          cluster_id_s: {
            matches: 100,
            groups: clusterIds.map(id => ({
              groupValue: id,
              doclist: { numFound: 5, start: 0, docs: [passage(`passage-${id}`, id)] },
            })),
          },
        },
      }
    : { response: { docs: [], numFound: 100 }, facets: { count: 100, groupsCount: count } }

describe('TextReusePassages', () => {
  const filters: Filter[] = [{ type: 'textReuseClusterSize', q: '2 TO 2' }]

  it('groups passages across shards and keeps the query filters', async () => {
    const { service, requests } = buildService(groupedResponse(['a', 'b'], 40))
    const result = await service.find({
      query: { filters, group_by: 'textReuseClusterId', limit: 2, offset: 4, order_by: '-clusterSize' },
    })

    assert.equal(requests.length, 2)
    requests.forEach(({ filter }) => assert.deepEqual(filter, ['cluster_size_l:[2 TO 2]']))

    const [groups, count] = requests
    assert.deepEqual(groups.params, {
      group: true,
      'group.field': 'cluster_id_s',
      'group.limit': 1,
      'group.sort': 'meta_date_dt desc',
    })
    assert.equal(groups.limit, 2)
    assert.equal(groups.offset, 4)
    assert.equal(groups.sort, 'cluster_size_l desc, id asc')
    assert.equal(count.limit, 0)
    assert.deepEqual(count.facet, { groupsCount: 'hll(cluster_id_s)' })

    assert.deepEqual(
      result.data?.map(d => d.textReuseCluster.id),
      ['a', 'b']
    )
    assert.equal(result.total, 40)
  })

  it('returns the exact total on the last page', async () => {
    const { service } = buildService(groupedResponse(['a'], 43))
    const result = await service.find({
      query: { filters, group_by: 'textReuseClusterId', limit: 10, offset: 40 },
    })
    assert.equal(result.total, 41)
  })

  it('never reports fewer groups than already returned', async () => {
    const { service } = buildService(groupedResponse(['a', 'b'], 41))
    const result = await service.find({
      query: { filters, group_by: 'textReuseClusterId', limit: 2, offset: 40 },
    })
    assert.equal(result.total, 42)
  })

  it('returns an empty result when no group matches', async () => {
    const { service } = buildService(groupedResponse([], 0))
    const result = await service.find({ query: { filters, group_by: 'textReuseClusterId' } })
    assert.deepEqual(result, { data: [], total: 0, limit: 10, offset: 0 })
  })

  it('does not group without group_by', async () => {
    const { service, requests } = buildService(() => ({
      response: { docs: [passage('1', 'a'), passage('2', 'a')], numFound: 2 },
    }))
    const result = await service.find({ query: { filters } })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].params, undefined)
    assert.equal(result.data?.length, 2)
    assert.equal(result.total, 2)
  })
})
