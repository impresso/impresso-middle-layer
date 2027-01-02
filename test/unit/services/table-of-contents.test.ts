import { strict as assert } from 'assert'
import { Service } from '@/services/table-of-contents/table-of-contents.class.js'

const getTableOfContents = async (docs: Record<string, unknown>[]) => {
  let requestBody: Record<string, any> = {}
  const solr = {
    select: async (_namespace: string, request: { body: Record<string, any> }) => {
      requestBody = request.body
      return { response: { docs, start: 0, numFound: docs.length } }
    },
  }
  const app = { service: () => solr, get: () => undefined } as any
  const result = await new Service({ app, name: 'table-of-contents' }).get('lauto-1941-01-05-a', {})
  return { requestBody, result }
}

describe('table-of-contents service', () => {
  it('requests the articles in reading order, then by id', async () => {
    const { requestBody } = await getTableOfContents([])
    assert.equal(requestBody.sort, 'reading_order_i asc, id asc')
    assert.ok(requestBody.fields.split(',').includes('reading_order_i'))
  })

  it('returns the reading order and keeps the order of Solr', async () => {
    const { result } = await getTableOfContents([
      { id: 'lauto-1941-01-05-a-i0003', reading_order_i: 2, page_id_ss: ['lauto-1941-01-05-a-p0001'] },
      { id: 'lauto-1941-01-05-a-i0002', reading_order_i: 17, page_id_ss: ['lauto-1941-01-05-a-p0001'] },
    ])
    assert.deepEqual(
      result.articles.map(({ id, readingOrder }) => [id, readingOrder]),
      [
        ['lauto-1941-01-05-a-i0003', 2],
        ['lauto-1941-01-05-a-i0002', 17],
      ]
    )
  })

  it('leaves the reading order out when the issue has none', async () => {
    const { result } = await getTableOfContents([{ id: 'NZZ-1900-01-03-a-i0001' }])
    assert.equal('readingOrder' in result.articles[0], false)
  })
})
