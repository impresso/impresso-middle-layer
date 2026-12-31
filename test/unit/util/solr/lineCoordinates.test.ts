import assert from 'node:assert/strict'
import { getLineCoordinatesByPage, PageTokens } from '@/util/solr/lineCoordinates.js'

describe('getLineCoordinatesByPage', () => {
  it('returns the box around the tokens of each line, over several pages', () => {
    // "Un mot deux trois "
    const pages: PageTokens[] = [
      {
        id: 'p1',
        t: [
          { c: [12, 14, 20, 18], s: 0, l: 2 },
          { c: [40, 11, 30, 18], s: 3, l: 3 },
          { c: [12, 41, 40, 18], s: 7, l: 4 },
        ],
      },
      { id: 'p2', t: [{ c: [6, 6, 50, 18], s: 12, l: 5 }] },
    ]

    assert.deepEqual(
      [...getLineCoordinatesByPage(pages, [6, 11, 17])],
      [
        [
          'p1',
          [
            [12, 11, 58, 21],
            [12, 41, 40, 18],
          ],
        ],
        ['p2', [[6, 6, 50, 18]]],
      ]
    )
  })

  it('keeps the two parts of a hyphenated word on their own lines', () => {
    // "le journal du " with "jour-" at the end of the first line
    const pages: PageTokens[] = [
      {
        id: 'p1',
        t: [
          { c: [0, 0, 20, 10], s: 0, l: 2 },
          { c: [30, 0, 40, 10], s: 3, l: 4, hy1: true },
          { c: [0, 20, 30, 10], s: 3, l: 7 },
          { c: [40, 20, 20, 10], s: 11, l: 2 },
        ],
      },
    ]

    assert.deepEqual(getLineCoordinatesByPage(pages, [3, 13]).get('p1'), [
      [0, 0, 70, 10],
      [0, 20, 60, 10],
    ])
  })

  it('leaves out tokens after the last line break', () => {
    const pages: PageTokens[] = [
      {
        id: 'p1',
        t: [
          { c: [0, 0, 20, 10], s: 0, l: 2 },
          { c: [0, 20, 20, 10], s: 3, l: 2 },
        ],
      },
    ]
    assert.deepEqual(getLineCoordinatesByPage(pages, [2]).get('p1'), [[0, 0, 20, 10]])
  })

  it('returns nothing if there are fewer lines than line breaks', () => {
    const pages: PageTokens[] = [{ id: 'p1', t: [{ c: [0, 0, 20, 10], s: 0, l: 2 }] }]
    assert.equal(getLineCoordinatesByPage(pages, [2, 8]).size, 0)
  })

  it('returns nothing if there are no tokens', () => {
    assert.equal(getLineCoordinatesByPage([{ id: 'p1' }], [2]).size, 0)
  })
})
