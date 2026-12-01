import { BadRequest } from '@feathersjs/errors'

const orderings = [
  { value: 'name', field: 'name', direction: 'ASC' },
  { value: '-name', field: 'name', direction: 'DESC' },
  { value: 'description', field: 'description', direction: 'ASC' },
  { value: '-description', field: 'description', direction: 'DESC' },
  { value: 'creationDate', field: 'creationDate', direction: 'ASC' },
  { value: '-creationDate', field: 'creationDate', direction: 'DESC' },
  { value: 'lastModifiedDate', field: 'lastModifiedDate', direction: 'ASC' },
  { value: '-lastModifiedDate', field: 'lastModifiedDate', direction: 'DESC' },
  { value: 'countItems', field: 'countItems', direction: 'ASC' },
  { value: '-countItems', field: 'countItems', direction: 'DESC' },
] as const

export type SearchQueryOrder = (typeof orderings)[number]['value']

export interface SearchQueriesFindQuery {
  limit?: number
  offset?: number
  term?: string
  order_by?: SearchQueryOrder
}

/** Validate both external requests and internal calls before building SQL. */
export function parseFindQuery(term: unknown, orderBy: unknown) {
  if (term !== undefined && (typeof term !== 'string' || term.length > 200)) {
    throw new BadRequest('term must be a string of at most 200 characters')
  }
  const order = orderings.find(item => item.value === (orderBy ?? '-lastModifiedDate'))
  if (!order) throw new BadRequest('Invalid search query order_by')
  return { term: typeof term === 'string' ? term.trim() : '', order }
}
