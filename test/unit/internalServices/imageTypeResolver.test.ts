import assert from 'assert'
import { buildResolvers } from '@/internalServices/cachedResolvers.js'
import { ImpressoApplication } from '@/types.js'

describe('image visual content resolver', () => {
  const app = { get: () => undefined, service: () => undefined } as unknown as ImpressoApplication

  for (const id of ['not_image', 'Not an Image', 'Non-image region']) {
    it(`labels "${id}" with the title from impresso-schemas`, async () => {
      assert.deepEqual(await buildResolvers(app).imageVisualContent(id), { id, label: 'Non-image region' })
    })
  }

  it('keeps an unknown value as its label', async () => {
    assert.deepEqual(await buildResolvers(app).imageVisualContent('unknown'), { id: 'unknown', label: 'unknown' })
  })
})
