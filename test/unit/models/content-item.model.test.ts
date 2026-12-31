import assert from 'node:assert/strict'
import { AllDocumentFields, extractFirstAvailableValue, toContentItem } from '@/models/content-item.js'

describe('extractFirstAvailableValue', () => {
  it('returns undefined for undefined', () => {
    assert.equal(extractFirstAvailableValue(undefined), undefined)
  })

  it('returns undefined for an empty array', () => {
    assert.equal(extractFirstAvailableValue([]), undefined)
  })

  it('returns the only value of an array with one element', () => {
    assert.equal(extractFirstAvailableValue(['only value']), 'only value')
  })

  it('returns a single string as is', () => {
    assert.equal(extractFirstAvailableValue('single value'), 'single value')
  })
})

describe('toContentItem', () => {
  const doc = {
    id: 'GDL-1900-01-01-a-i0001',
    page_id_ss: ['GDL-1900-01-01-a-p0001', 'GDL-1900-01-01-a-p0002'],
    page_nb_is: [1, 2],
  } as unknown as AllDocumentFields

  const getLines = (fields: Record<string, unknown>) =>
    toContentItem({ ...doc, ...fields }).facsimile?.pages?.map(page => page.lineCoordinates)

  it('returns the line coordinates of each page of a full document', () => {
    const pages = [
      { id: 'GDL-1900-01-01-a-p0001', n: 1, t: [{ c: [1, 2, 3, 4], s: 0, l: 2 }] },
      { id: 'GDL-1900-01-01-a-p0002', n: 2, t: [{ c: [5, 6, 7, 8], s: 3, l: 2 }] },
    ]
    const expected = [[[1, 2, 3, 4]], [[5, 6, 7, 8]]]
    assert.deepEqual(getLines({ pp_plain: pages, lb_plain: [2, 5] }), expected)
    assert.deepEqual(getLines({ pp_plain: JSON.stringify(pages), lb_plain: '[2,5]' }), expected)
  })

  it('returns empty lists if the tokens do not match the line breaks', () => {
    assert.deepEqual(getLines({ pp_plain: [], lb_plain: [2, 5] }), [[], []])
  })

  it('does not return line coordinates for documents without tokens', () => {
    assert.deepEqual(getLines({}), [undefined, undefined])
    assert.deepEqual(getLines({ lb_plain: [2, 5] }), [undefined, undefined])
  })
})
