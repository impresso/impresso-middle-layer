/**
 * https://solr.apache.org/guide/8_1/json-facet-api.html#range-facet-parameters
 */
export interface SolrRangeFacetQueryParams {
  type: 'range'
  field: string
  start: string | number
  end: string | number
  gap: string | number

  other?: 'before' | 'after' | 'between' | 'none' | 'all'
  include?: 'lower' | 'upper' | 'edge' | 'outer' | 'all'
}

/**
 * https://solr.apache.org/guide/8_1/json-facet-api.html#terms-facet
 */
export interface SolrTermsFacetQueryParams {
  type: 'terms'
  field: string

  offset?: number
  limit?: number
  sort?: {
    count?: 'asc' | 'desc'
    index?: 'asc' | 'desc'
  }
  mincount?: number
  numBuckets?: boolean

  /** Ask the shards that left a returned value out of their top list for its count. */
  refine?: boolean
  /** Number of values above `limit` requested from every shard. */
  overrequest?: number

  prefix?: string

  // subfacets
  facet?: Record<string, SolrFacetQueryParams>
}

export type SolrFacetQueryParams = SolrRangeFacetQueryParams | SolrTermsFacetQueryParams | string

const TermsFacetOverrequest = 100

/**
 * In a sharded index every shard returns only its own top values. Without `refine`
 * the counts of values outside the top of some shards are too low.
 * `overrequest` makes it less likely that a value is missed altogether.
 */
export const withAccurateCounts = <T extends Exclude<SolrFacetQueryParams, string>>(params: T): T =>
  params.type === 'terms' ? { ...params, refine: true, overrequest: TermsFacetOverrequest } : params

export const isSolrRangeFacetQueryParams = (params: SolrFacetQueryParams): params is SolrRangeFacetQueryParams => {
  return (params as SolrRangeFacetQueryParams)?.type === 'range'
}

export const isSolrTermsFacetQueryParams = (params: SolrFacetQueryParams): params is SolrTermsFacetQueryParams => {
  return (params as SolrTermsFacetQueryParams)?.type === 'terms'
}
