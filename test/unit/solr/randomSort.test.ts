import { strict as assert } from 'assert'
import { notCachingCollectionItemsStrategyBuilder } from '@/util/solr/cacheControl.js'
import { getDailySeed, getRandomSort, isOneOffRandomRequest } from '@/util/solr/randomSort.js'

const body = (sort: string) => JSON.stringify({ query: '*:*', sort, params: { hl: false } })

describe('random sort', () => {
  it('uses the UTC date as the seed of the day', () => {
    assert.equal(getDailySeed(new Date('2027-01-02T00:30:00+01:00')), '20270101')
    assert.equal(getDailySeed(new Date('2027-01-02T00:00:00Z')), '20270102')
  })

  it('recognises requests with another seed than the one of the day', () => {
    const now = new Date('2027-01-02T12:00:00Z')
    assert.equal(isOneOffRandomRequest(body(`type_l0_tp asc, ${getRandomSort('20270102')}`), now), false)
    assert.equal(isOneOffRandomRequest(body(`type_l0_tp asc, ${getRandomSort('20270101')}`), now), true)
    assert.equal(isOneOffRandomRequest(body(`type_l0_tp asc, ${getRandomSort('abc123')}`), now), true)
    assert.equal(isOneOffRandomRequest(body('meta_date_dt desc'), now), false)
  })

  it('caches only the order of the day', () => {
    const strategy = notCachingCollectionItemsStrategyBuilder({
      namespaces: [{ namespaceId: 'collection_items', serverId: 'default', index: 'impresso_collection_items' }],
    } as any)
    const action = (sort: string) => strategy('http://solr/images/select', body(sort), '{}')

    assert.equal(action(getRandomSort(getDailySeed())), 'cache')
    assert.equal(action(getRandomSort('abc123')), 'bypass')
    assert.equal(action('meta_date_dt desc'), 'cache')
  })
})
