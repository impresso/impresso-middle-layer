import assert from 'assert'
import { asDaterangeSuggestions } from '@/services/suggestions/suggestions.class.js'

const suggest = async (q: string) => (await asDaterangeSuggestions({ q })).map(({ daterange }) => daterange)

describe('asDaterangeSuggestions', () => {
  const cases: [string, string[]][] = [
    ['1910', ['1910-01-01T00:00:00Z TO 1910-12-31T23:59:59Z']],
    ['1910-1912', ['1910-01-01T00:00:00Z TO 1912-12-31T23:59:59Z']],
    ['March 5 1910', ['1910-03-05T00:00:00Z TO 1910-03-05T23:59:59Z']],
    ['1910-03-05', ['1910-03-05T00:00:00Z TO 1910-03-05T23:59:59Z']],
    ['1 Jan 1910 at 10:30', ['1910-01-01T00:00:00Z TO 1910-01-01T23:59:59Z']],
    ['March 1910', ['1910-03-01T00:00:00Z TO 1910-03-31T23:59:59Z']],
    ['February 1912', ['1912-02-01T00:00:00Z TO 1912-02-29T23:59:59Z']],
    ['March 1910 to May 1910', ['1910-03-01T00:00:00Z TO 1910-05-31T23:59:59Z']],
    ['March to May 1910', ['1910-03-01T00:00:00Z TO 1910-05-31T23:59:59Z']],
    ['December to February 1911', ['1910-12-01T00:00:00Z TO 1911-02-28T23:59:59Z']],
    ['5-7 March 1910', ['1910-03-05T00:00:00Z TO 1910-03-07T23:59:59Z']],
  ]

  cases.forEach(([q, expected]) => {
    it(`suggests the full period for "${q}"`, async () => {
      assert.deepStrictEqual(await suggest(q), expected)
    })
  })

  const withoutYear = ['March', '5 March', 'Monday', 'Marching']
  withoutYear.forEach(q => {
    it(`suggests nothing for "${q}" because no year is given`, async () => {
      assert.deepStrictEqual(await suggest(q), [])
    })
  })
})
