import { BadRequest } from '@feathersjs/errors'
import { getLogger } from '@/logger.js'

const logger = getLogger(['impresso', 'services', 'search-queries'])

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

const defaultOrdering = orderings[7]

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
  // Unknown values fall back to the default instead of failing, as legacy clients may send other orderings.
  const order = orderBy === undefined ? defaultOrdering : orderings.find(item => item.value === orderBy)
  if (!order) logger.warn(`Ignoring unsupported search query order_by: ${JSON.stringify(orderBy)}`)
  return { term: typeof term === 'string' ? term.trim() : '', order: order ?? defaultOrdering }
}
