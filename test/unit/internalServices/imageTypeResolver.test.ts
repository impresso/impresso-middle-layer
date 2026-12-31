import assert from 'assert'
import { buildResolvers } from '@/internalServices/cachedResolvers.js'
import { ImpressoApplication } from '@/types.js'

describe('image visual content resolver', () => {
  const app = { get: () => undefined, service: () => undefined } as unknown as ImpressoApplication

  for (const id of ['not_image', 'Not an Image', 'Non-image region', 'Possible non-image region']) {
    it(`labels "${id}" with the title from impresso-schemas`, async () => {
      assert.deepEqual(await buildResolvers(app).imageVisualContent(id), { id, label: 'Possible non-image region' })
    })
  }

  it('keeps an unknown value as its label', async () => {
    assert.deepEqual(await buildResolvers(app).imageVisualContent('unknown'), { id: 'unknown', label: 'unknown' })
  })
})

describe('image type resolvers', () => {
  const app = { get: () => undefined, service: () => undefined } as unknown as ImpressoApplication
  const resolvers = buildResolvers(app)

  const cases = [
    ['imageTechnique', 'Photographic', ['photograph', 'Photograph', 'Photographic']],
    ['imageTechnique', 'Non-photographic', ['not_photograph', 'Not a Photograph']],
    ['imageCommunicationGoal', 'Decorative', ['decorative', 'Decorative']],
    [
      'imageCommunicationGoal',
      'Informative or illustrative',
      ['informative_or_illustrative', 'Informative or Illustrative'],
    ],
    ['imageContentType', 'Scene with people', ['human_rep_scene', 'Human Representation - Scene']],
    ['imageContentType', 'Fashion image', ['human_rep_fashion_visual', 'Human Representation - Fashion Visual']],
    ['imageContentType', 'Weather map', ['map_weather', 'Map - Weather']],
    ['imageContentType', 'Other', ['other', 'Other']],
  ] as const

  for (const [type, label, ids] of cases) {
    for (const id of ids) {
      it(`labels ${type} "${id}" with "${label}"`, async () => {
        assert.deepEqual(await resolvers[type](id), { id, label })
      })
    }
  }
})
