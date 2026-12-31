import { NotFound } from '@feathersjs/errors'
import { getLogger } from '@/logger.js'
import { Params } from '@feathersjs/feathers'
import { Filter } from 'impresso-jscommons'
import { SelectRequestBody, SimpleSolrClient } from '@/internalServices/simpleSolr.js'
import { AllDocumentFields } from '@/models/text-reuse-passage.js'
import TextReusePassage, { SolrFields } from '@/models/text-reuse-passages.model.js'
import { ImpressoApplication } from '@/types.js'
import { parseOrderBy } from '@/util/queryParameters.js'
import { buildSolrQuery } from '@/util/solr/queryBuilder.js'

const logger = getLogger(['impresso', 'services', 'text-reuse-passages'])

export const OrderByKeyToField = {
  clusterSize: SolrFields.clusterSize,
  lexicalOverlap: SolrFields.lexicalOverlap,
  timeDifferenceDay: SolrFields.timeDifferenceDay,
  size: SolrFields.size,
  date: SolrFields.date,
}

export const GroupByValues = ['textReuseClusterId']

const DefaultLimit = 10

type OrderByKey = keyof typeof OrderByKeyToField

interface FindQuery {
  filters: Filter[]
  /** A leading `-` means descending. */
  order_by?: OrderByKey | `-${OrderByKey}`
  group_by?: keyof typeof SolrFields
  limit?: number
  offset?: number
}

interface FindParams extends Params<FindQuery> {}

export class TextReusePassages {
  private solr: SimpleSolrClient
  private app: ImpressoApplication

  constructor(app: ImpressoApplication) {
    this.solr = app.service('simpleSolrClient')
    this.app = app
  }

  async find(params: FindParams) {
    // retrieve all fields
    const fl = '*' // Object.values(TextReuseCluster.SolrFields).join(',')
    const filters = params.query?.filters ?? []
    const [orderByField, orderByDescending] = parseOrderBy(params.query?.order_by, OrderByKeyToField)
    const { query, filter } = buildSolrQuery(
      filters,
      this.solr.namespaces.TextReusePassages,
      this.app.get('solrConfiguration').namespaces ?? [],
      this.app.get('features') ?? {}
    )
    const sort = orderByField ? `${orderByField} ${orderByDescending ? 'desc' : 'asc'}, id asc` : null
    const groupBy = params.query?.group_by
    const { limit, offset } = params.query ?? {}

    logger.debug(`find q: ${query} - index: ${this.solr.namespaces.TextReusePassages} - groupby: ${groupBy}`)

    const body: SelectRequestBody = { query, filter, fields: fl, limit, offset, sort: sort ?? undefined }
    const { docs, total } = groupBy
      ? await this.findGrouped(body, SolrFields[groupBy])
      : await this.solr
          .select<AllDocumentFields>(this.solr.namespaces.TextReusePassages, { body })
          .then(({ response }) => ({ docs: response?.docs, total: response?.numFound }))

    return {
      data: docs?.map(doc => TextReusePassage.fromSolr(doc)),
      total, // "<total number of records>",
      limit: limit ?? DefaultLimit, // "<max number of items per page>",
      offset: offset ?? 0, // "<number of skipped items (offset)>",
    }
  }

  /**
   * Returns the latest passage of every group.
   *
   * Passages of a cluster are spread over several Solr shards. The collapse filter removes
   * duplicates within a shard only, so it returned a cluster once per shard. Result grouping
   * merges the groups of all shards.
   */
  private async findGrouped(body: SelectRequestBody, field: string) {
    const [{ grouped }, { facets }] = await Promise.all([
      this.solr.select<AllDocumentFields>(this.solr.namespaces.TextReusePassages, {
        body: {
          ...body,
          params: {
            group: true,
            'group.field': field,
            'group.limit': 1,
            'group.sort': `${SolrFields.date} desc`,
          },
        },
      }),
      // `group.ngroups` counts a group once per shard, `hll` merges the shards. It is exact for
      // small results and an estimate for large ones.
      this.solr.select(this.solr.namespaces.TextReusePassages, {
        body: { query: body.query, filter: body.filter, limit: 0, facet: { groupsCount: `hll(${field})` } },
      }),
    ])

    const groups: { doclist: { docs: AllDocumentFields[] } }[] = grouped?.[field]?.groups ?? []
    const docs = groups.flatMap(({ doclist }) => doclist.docs)

    const estimate = Number(facets?.groupsCount ?? 0)
    const { limit = DefaultLimit, offset = 0 } = body
    const seen = offset + docs.length
    // A page that is not full is the last one, so the exact total is known.
    const isLastPage = docs.length > 0 && docs.length < limit
    return { docs, total: isLastPage ? seen : docs.length > 0 ? Math.max(estimate, seen) : estimate }
  }

  async get(id: string) {
    // return the corresponding textReusePassages instance.
    const doc = await this.solr.selectOne<AllDocumentFields>(this.solr.namespaces.TextReusePassages, {
      body: {
        query: [id].map(d => `${SolrFields.id}:${d.split(':').join('\\:')}`).join(' OR '),
        params: {
          hl: false,
        },
        limit: 1,
        // all of them
        fields: Object.values(SolrFields).join(','),
      },
    })
    const textReusePassage = doc != null ? TextReusePassage.fromSolr(doc) : undefined
    logger.debug(`textReusePassages: ${textReusePassage}`)
    if (textReusePassage == null) return new NotFound(id)
    return textReusePassage
  }
}
