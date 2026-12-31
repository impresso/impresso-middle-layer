import { BadRequest } from '@feathersjs/errors'
import { SolrMappings } from '@/data/constants.js'
import { withAccurateCounts } from '@/data/types.js'

/**
 * @typedef {import('./index.d.ts').Response} Response
 * @typedef {import('./index.d.ts').Request} Request
 * @typedef {import('./index.d.ts').FacetRequest} FacetRequest
 * @typedef {import('impresso-jscommons').Filter} Filter
 */

import { getFacetsFromSolrResponse } from '@/services/search/search.extractors.js'
import { buildSolrQuery, queryNodeToString } from '@/util/solr/queryBuilder.js'
import { SolrNamespaces } from '@/solr.js'

/**
 * Filters that match the results all the sets have in common.
 *
 * `buildSolrQuery` combines separate filters with AND, so the filters of all the
 * sets are kept side by side and only identical ones are left out. Two filters of
 * the same type must not be merged into one: "de OR fr" and "de OR lb" have "de" in
 * common, not "de OR fr OR lb".
 *
 * @param {Filter[][]} filtersSets
 * @returns {Filter[]}
 */
export function getCommonFilters(filtersSets) {
  const filters = new Map()
  filtersSets.flat().forEach(filter => {
    const { type, context = 'include', precision = 'exact', op = 'OR', q } = filter
    const values = [q ?? []].flat()
    // Solr accepts only one embedding per query: the first one is used.
    // The operator only matters between several values.
    const key =
      type === 'embedding'
        ? type
        : JSON.stringify([type, context, precision, values.length > 1 ? op : null, values])
    if (!filters.has(key)) filters.set(key, filter)
  })
  return [...filters.values()]
}

/** Matches everything: carries no constraint and is dropped when other clauses are present. */
const MATCH_ALL = '*:*'

/**
 * Serialise the query and filter nodes of a constraint subquery into a single
 * classic Solr query string, as expected by the `q` of a "query" type facet.
 *
 * @param {import('@/util/solr/queryBuilder.js').SolrQueryNode} query
 * @param {import('@/util/solr/queryBuilder.js').SolrQueryNode[]} filters
 * @returns {string}
 */
function constraintQueryString(query, filters) {
  const nodes = [query, ...filters].filter(node => node !== MATCH_ALL)
  if (nodes.length === 0) return MATCH_ALL
  return queryNodeToString(nodes.length === 1 ? nodes[0] : { bool: { must: nodes } })
}

/**
 * Create SOLR query for getting facets.
 * There are two types of facet sections in the query: simple and constrained.
 *
 * Simple type is a standard "term" facet for a field which returns N top items.
 *
 * Constrained type is created when for a certain field we need to retrieve counts
 * of certain variables provided in buckets of a facet of particular type in `constraintFacets`.
 * An example of a constrained facet section could be a "person" facet where we want to retrieve
 * counts of documents that mention persons with IDs "A", "B" and "C". To achieve this we create
 * a separate facet entry for every person ID. Such entry has a type "query" and a filter ("q")
 * matching particular ID.
 *
 * See unit tests for examples.
 *
 * @param {Filter[]} filters
 * @param {FacetRequest[]} facetsRequests
 * @param {Facet[]} constraintFacets
 * @param {SolrServerNamespaceConfiguration[]} solrNamespacesConfiguration
 * @param {FeaturesConfig} featuresConfig
 * @returns {any}
 */
export function createSolrQuery(filters, facetsRequests, constraintFacets = [], solrNamespacesConfiguration = [], featuresConfig = {}) {
  const { query, filter } = buildSolrQuery(filters, SolrNamespaces.Search, solrNamespacesConfiguration, featuresConfig)

  const facets = facetsRequests.reduce((acc, { type, offset, limit }) => {
    const facet = SolrMappings.search.facets[type]
    if (facet == null) throw new BadRequest(`Unknown facet type: "${type}"`)

    // 1. See if there is a constraint for this particular facet type.
    const constraintFacet = constraintFacets.find(({ type: facetType }) => facetType === type)

    // 2. If there is a constraint.
    if (constraintFacet != null) {
      // Go through every bucket in the constraint
      return constraintFacet.buckets.reduce((facetAcc, { val }, index) => {
        // Create a Solr query for this bucket's value.
        const { query: constraintQuery, filter: constraintFilters } = buildSolrQuery(
          [{ type, q: val }],
          SolrNamespaces.Search,
          solrNamespacesConfiguration,
          featuresConfig
        )
        // Create a constrained entry in the query.
        // NOTE: the `q` of a "query" facet is a classic query string - it does not
        // accept the JSON query DSL - so the nodes are serialised to a string here.
        return {
          ...facetAcc,
          [`constrained__${type}__${index}`]: {
            type: 'query',
            q: constraintQueryString(constraintQuery, constraintFilters),
          },
        }
      }, acc)
    }

    // 3. Otherwise create a standard facet entry.
    return {
      ...acc,
      [type]: withAccurateCounts({
        ...facet,
        offset: offset == null ? facet.offset : offset,
        limit: limit == null ? facet.limit : limit,
      }),
    }
  }, {})

  return {
    query,
    filter,
    limit: 0,
    params: { hl: false },
    facet: facets,
  }
}

const ConstrainedFacetRegex = /^constrained__(.+)__(\d+)$/
/**
 * This method normalises SOLR response to a request created with `createSolrQuery`.
 * There we constrained certain term facets and in this function we normalise these
 * facets to the standard term facet form that can be understood by facet parsing code.
 *
 * See unit tests for examples.
 *
 * @param {object} solrResponse
 * @param {Facet[]} constraintFacets
 *
 * @returns {object}
 */
export function normaliseFacetsInSolrResponse(solrResponse = {}, constraintFacets = []) {
  const { facets: responseFacets } = solrResponse
  const normalisedFacets = Object.keys(responseFacets).reduce((acc, key) => {
    if (typeof responseFacets[key] !== 'object') return { ...acc, [key]: responseFacets[key] }

    const constrainedFacetMatch = key.match(ConstrainedFacetRegex)
    if (constrainedFacetMatch == null) return { ...acc, [key]: responseFacets[key] }

    const [, constrainedFacetType, constrainedIndexString] = constrainedFacetMatch
    const constrainedIndex = parseInt(constrainedIndexString, 10)

    const constraintFacet = constraintFacets.find(({ type }) => type === constrainedFacetType)
    if (constraintFacet == null) {
      throw new Error(`Found constrained facet "${constrainedFacetType}" in response but no facet provided for it`)
    }

    const facet = acc[constrainedFacetType] == null ? { numBuckets: 0, buckets: [] } : acc[constrainedFacetType]

    facet.numBuckets += 1
    facet.buckets = facet.buckets.concat([
      {
        count: responseFacets[key].count,
        val: constraintFacet.buckets[constrainedIndex].val,
      },
    ])

    acc[constrainedFacetType] = facet

    return acc
  }, {})

  return {
    ...solrResponse,
    facets: normalisedFacets,
  }
}

/**
 * @param {any} solrResponse
 * @returns {Promise<Facet[]>}
 */
async function getResponseFacetsFromSolrResponse(solrResponse, app) {
  const facets = await getFacetsFromSolrResponse(solrResponse, app)
  return Object.keys(facets)
    .filter(type => typeof facets[type] === 'object')
    .map(type => ({
      ...facets[type],
      type,
    }))
}

export class SearchQueriesComparison {
  async setup(app) {
    /** @type {import('@/internalServices/simpleSolr.js').SimpleSolrClient} */
    this.solr = app.service('simpleSolrClient')

    this.app = app

    // this.handlers = {
    //   intersection: this.findIntersectingItemsBetweenQueries.bind(this),
    // };
  }

  /**
   * @param {Request} request
   *
   * @returns {Promise<Response>}
   */
  async create(request) {
    const intersectionFilters = getCommonFilters(request.filtersSets)

    const intersectionSolrQuery = createSolrQuery(
      intersectionFilters,
      request.facets,
      [],
      this.app.get('solrConfiguration').namespaces ?? [],
      this.app.get('features') ?? {}
    )
    const intersectionFacets = await this.solr
      .select(SolrNamespaces.Search, { body: intersectionSolrQuery })
      .then(r => getResponseFacetsFromSolrResponse(r, this.app))

    const otherQueries = request.filtersSets.map(filtersSet =>
      createSolrQuery(
        filtersSet,
        request.facets,
        intersectionFacets,
        this.app.get('solrConfiguration').namespaces ?? [],
        this.app.get('features') ?? {}
      )
    )

    const otherQueriesFacets = await Promise.all(
      otherQueries.map(query =>
        this.solr
          .select(SolrNamespaces.Search, { body: query })
          .then(response => normaliseFacetsInSolrResponse(response, intersectionFacets))
          .then(r => getResponseFacetsFromSolrResponse(r, this.app))
      )
    )

    return {
      facetsSets: otherQueriesFacets,
      intersectionFacets,
      facetsIds: request.facets.map(({ type }) => type),
    }
  }
}
