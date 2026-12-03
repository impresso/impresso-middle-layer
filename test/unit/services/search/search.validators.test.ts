import { strict as assert } from 'assert'
import { BadRequest } from '@feathersjs/errors'
import { sanitize } from '@/hooks/params.js'
import { eachFilterValidator, paramsValidator } from '@/services/search/search.validators.js'

describe('search validators: filter label', () => {
  it('accepts and preserves an optional label of up to 100 characters', () => {
    const label = 'a'.repeat(100)
    assert.equal(sanitize({ type: 'year', label }, eachFilterValidator).label, label)
    assert.equal(sanitize({ type: 'year' }, eachFilterValidator).label, undefined)
  })

  it('rejects labels longer than 100 characters', () => {
    assert.throws(
      () => sanitize({ type: 'year', label: 'a'.repeat(101) }, eachFilterValidator),
      (error: unknown) => error instanceof BadRequest && error.data.label.code === 'NotValidLength',
    )
  })

  it('rejects array labels', () => {
    assert.throws(
      () => sanitize({ type: 'year', label: ['label'] }, eachFilterValidator),
      (error: unknown) => error instanceof BadRequest && error.data.label.code === 'NotValidCustomFunction',
    )
  })
})

describe('search validators: order_by', () => {
  it('accepts readingOrder and -readingOrder', () => {
    assert.ok(paramsValidator.order_by.choices.includes('readingOrder'))
    assert.ok(paramsValidator.order_by.choices.includes('-readingOrder'))
  })

  it('maps readingOrder to ascending reading_order_i', () => {
    assert.equal(paramsValidator.order_by.transform('readingOrder'), 'reading_order_i asc')
  })

  it('maps -readingOrder to descending reading_order_i', () => {
    assert.equal(paramsValidator.order_by.transform('-readingOrder'), 'reading_order_i desc')
  })
})
