import { strict as assert } from 'assert'
import type { Filter } from '@/models/index.js'
import { Images, OrderByChoices, PublicOrderByChoices } from '@/services/images/images.class.js'
import { getDocs } from '@/services/images/images.schema.js'
import { getDailySeed } from '@/util/solr/randomSort.js'
import { setupTestApp, withSolr } from '../../../helpers/app.js'

describe('Images', () => {
  let testApp: ReturnType<typeof setupTestApp<[ReturnType<typeof withSolr>]>>
  let images: Images

  before(() => {
    testApp = setupTestApp(withSolr())
    images = new Images(testApp.app, testApp.app.service('simpleSolrClient'), testApp.app.service('media-sources'), [])
  })

  after(async () => {
    await testApp.teardown()
  })

  beforeEach(() => {
    testApp.solrSelectCalls.length = 0
  })

  describe('order_by', () => {
    it('exposes readingOrder choices', () => {
      assert.ok(OrderByChoices.includes('readingOrder'))
      assert.ok(OrderByChoices.includes('-readingOrder'))
    })

    it('sorts by reading_order_i ascending', async () => {
      await images.find({ query: { order_by: 'readingOrder' } })
      assert.equal(testApp.solrSelectCalls[0].sort, 'reading_order_i asc')
    })

    it('sorts by reading_order_i descending', async () => {
      await images.find({ query: { order_by: '-readingOrder' } })
      assert.equal(testApp.solrSelectCalls[0].sort, 'reading_order_i desc')
    })

    it('does not send a sort when order_by is missing', async () => {
      await images.find({ query: {} })
      assert.equal(testApp.solrSelectCalls[0].sort, undefined)
    })
  })

  describe('random order', () => {
    const lastCall = () => testApp.solrSelectCalls[testApp.solrSelectCalls.length - 1]

    it('puts non-image regions last and keeps a seed on the same replicas', async () => {
      await images.find({ query: { order_by: 'random', seed: 'abc123' } })
      assert.equal(lastCall().sort, 'type_l0_tp asc, random_abc123 asc, id asc')
      assert.deepEqual(lastCall().params, {
        hl: false,
        'shards.preference': 'replica.base:stable:hash:randomSeed',
        randomSeed: 'abc123',
      })
    })

    it('uses the seed of the day by default', async () => {
      await images.find({ query: { order_by: 'random' } })
      assert.equal(lastCall().sort, `type_l0_tp asc, random_${getDailySeed()} asc, id asc`)
    })

    it('rejects seeds that could change the sort', async () => {
      for (const seed of ['', 'a b', '1 asc, id desc', 'x'.repeat(33)]) {
        await assert.rejects(images.find({ query: { order_by: 'random', seed } }), { name: 'BadRequest' })
      }
      assert.equal(testApp.solrSelectCalls.length, 0)
    })

    it('ignores the seed for other orders', async () => {
      await images.find({ query: { order_by: '-date', seed: 'abc123' } })
      assert.equal(lastCall().sort, 'meta_date_dt desc')
      assert.deepEqual(lastCall().params, { hl: false })
    })

    it('is offered in the web app, but not in the public API', () => {
      assert.ok(OrderByChoices.includes('random'))
      assert.ok(!(PublicOrderByChoices as string[]).includes('random'))
      assert.ok(JSON.stringify(getDocs(false)).includes('"random"'))
      const publicDocs = JSON.stringify(getDocs(true))
      assert.ok(!publicDocs.includes('"random"') && !publicDocs.includes('"seed"'))
    })
  })

  describe('issue filter', () => {
    it('translates an issue filter into a meta_issue_id_s Solr filter', async () => {
      await images.find({ query: { filters: [{ type: 'issue', q: ['GDL-1900-01-01-a'] }] } })

      const serialized = JSON.stringify(testApp.solrSelectCalls[0].filter)
      assert.ok(serialized.includes('meta_issue_id_s'), serialized)
      assert.ok(serialized.includes('GDL-1900-01-01-a'), serialized)
    })
  })

  describe('image types', () => {
    const getImage = async (doc: Record<string, unknown>) => {
      const service = new Images(
        testApp.app,
        testApp.app.service('simpleSolrClient'),
        { getLookup: async () => ({}) } as any,
        []
      )
      service.getImageDocument = async () =>
        ({ id: 'i1', iiif_url_s: 'https://example.org/iiif/1/full/full/0/default.jpg', ...doc }) as any
      return await service.get('i1')
    }

    it('returns the labels and the stored values', async () => {
      const image = await getImage({ type_l0_tp: 'not_image', type_l1_tp: 'photograph', type_l3_tp: 'human_rep_scene' })
      assert.deepEqual(image.imageTypes, {
        visualContent: 'Possible non-image region',
        technique: 'Photographic',
        visualContentType: 'Scene with people',
      })
      assert.deepEqual(image.imageTypeValues, {
        visualContent: 'not_image',
        technique: 'photograph',
        visualContentType: 'human_rep_scene',
      })
    })

    it('leaves both out for an image without types', async () => {
      const image = await getImage({})
      assert.ok(!('imageTypes' in image))
      assert.ok(!('imageTypeValues' in image))
    })
  })

  describe('similarity search', () => {
    const year1930: Filter = { type: 'daterange', q: '1930-01-01T00:00:00Z TO 1930-12-31T23:59:59Z' }
    const caption: Filter = { type: 'title', q: ['jeep'] }
    const embedding: Filter = {
      type: 'embedding',
      q: [`dinov2-1024:${Buffer.from(new Float32Array([0.5, 0.25]).buffer).toString('base64')}:24`],
    }
    const expectedKnn = { knn: { f: 'dinov2_emb_v1024', topK: 24, query: '[0.5,0.25]' } }
    const lastCall = () => testApp.solrSelectCalls[testApp.solrSelectCalls.length - 1]

    beforeEach(() => {
      // The reference image is loaded first to get its embedding.
      images.getImageDocument = async () => ({ dinov2_emb_v1024: [0.5, 0.25] }) as any
    })

    // Solr applies filters before the similarity search only if KNN is the main query.
    it('sends the similarity clause as the main query and keeps filters separate', async () => {
      await images.find({ query: { similar_to_image_id: 'image-1', limit: 24, filters: [year1930] } })

      assert.deepEqual(lastCall().query, expectedKnn)
      const filter = JSON.stringify(lastCall().filter)
      assert.ok(filter.includes('1930-01-01'), filter)
    })

    it('turns caption searches into filters', async () => {
      await images.find({ query: { similar_to_image_id: 'image-1', limit: 24, term: 'tour', filters: [caption] } })

      assert.deepEqual(lastCall().query, expectedKnn)
      const filter = JSON.stringify(lastCall().filter)
      assert.ok(filter.includes('caption_txt:tour'), filter)
      assert.ok(filter.includes('jeep'), filter)
    })

    it('does the same for an embedding filter', async () => {
      await images.find({ query: { limit: 24, term: 'tour', filters: [embedding, year1930, caption] } })

      assert.deepEqual(lastCall().query, expectedKnn)
      const filter = JSON.stringify(lastCall().filter)
      for (const part of ['1930-01-01', 'caption_txt:tour', 'jeep']) assert.ok(filter.includes(part), filter)
    })

    it('keeps caption searches in the main query without a similarity search', async () => {
      await images.find({ query: { term: 'tour', filters: [caption] } })

      const query = JSON.stringify(lastCall().query)
      assert.ok(query.includes('caption_txt:tour') && query.includes('jeep'), query)
      assert.deepEqual(lastCall().filter, [])
    })

    it('keeps the similarity ranking when a random order is requested', async () => {
      await images.find({ query: { similar_to_image_id: 'image-1', limit: 24, order_by: 'random', seed: 'abc123' } })
      assert.equal(lastCall().sort, undefined)
      await images.find({ query: { limit: 24, filters: [embedding], order_by: 'random', seed: 'abc123' } })
      assert.equal(lastCall().sort, undefined)
    })

    it('matches everything without a query', async () => {
      await images.find({ query: {} })
      assert.equal(lastCall().query, '*:*')
    })
  })
})
