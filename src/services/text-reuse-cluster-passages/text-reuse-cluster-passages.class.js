import { optionalMediaSourceToNewspaper } from '@/services/newspapers/newspapers.class.js'
import {
  getTextReuseClusterPassagesRequest,
  getPaginationInfoFromPassagesSolrResponse,
  convertPassagesSolrResponseToPassages,
  PassageFields,
} from '@/logic/textReuse/solr.js'
// import sequelize from '../../sequelize'
import { QueryGetIIIFManifests } from '@/logic/iiif.js'
import { toArticlePageDetails } from '@/logic/ids.js'
import { parseOrderBy } from '@/util/queryParameters.js'
import { measureTime } from '@/util/instruments.js'
import { SolrNamespaces } from '@/solr.js'
import { getToSelect } from '@/util/solr/adapters.js'

const OrderByKeyToField = {
  date: PassageFields.Date,
}

class TextReuseClusterPassages {
  constructor(options = {}, app) {
    this.options = options
    /** @type {import('../../internalServices/simpleSolr').SimpleSolrClient} */
    this.solr = app.service('simpleSolrClient')
    // /** @type {import('sequelize') & import('sequelize').Sequelize} */
    // this.sequelize = sequelize.client(app.get('sequelize'))
    this.sequelize = app.get('sequelizeClient')
    this.app = app
  }

  async find(params) {
    const { clusterId, offset = 0, limit = 10, orderBy } = params.query

    const [orderByField, orderByDescending] = parseOrderBy(orderBy, OrderByKeyToField)

    const [passages, info] = await this.solr
      .select(
        SolrNamespaces.TextReusePassages,
        getToSelect(getTextReuseClusterPassagesRequest(clusterId, offset, limit, orderByField, orderByDescending))
      )
      .then(response => [
        convertPassagesSolrResponseToPassages(response),
        getPaginationInfoFromPassagesSolrResponse(response),
      ])

    return { passages: await this.asPassageItems(passages, this.app), info }
  }

  async asPassageItems(passages, app) {
    const articleIdToPageId = passages
      .map(({ articleId, pageNumbers }) => toArticlePageDetails(articleId, pageNumbers[0]))
      .reduce((acc, { pageId, articleId }) => {
        acc[articleId] = pageId
        return acc
      }, {})

    const iiifDetails = await this.getIIIFUrlMap(Object.values(articleIdToPageId))
    const pageIdToIIIFUrl = iiifDetails.reduce((acc, { id, iiifUrl }) => {
      acc[id] = iiifUrl
      return acc
    }, {})

    const mediaSourcesLookup = await app.service('media-sources').getLookup()

    return Promise.all(
      passages.map(async ({ bitmapExplore, ...passage }) => {
        const iifUrl = pageIdToIIIFUrl[articleIdToPageId[passage.articleId]]
        return {
          passage,
          bitmapExplore,
          newspaper: optionalMediaSourceToNewspaper(mediaSourcesLookup[passage.journalId]),
          iiifUrls: iifUrl != null ? [iifUrl] : [],
        }
      })
    )
  }

  async getIIIFUrlMap(pageIds) {
    if (pageIds.length === 0) return []
    const results = await measureTime(
      () =>
        this.sequelize.query(QueryGetIIIFManifests, {
          replacements: { pageIds },
          type: this.sequelize.QueryTypes.SELECT,
        }),
      'text-reuse-cluster-passages.get.db.iiif'
    )

    return results
  }
}

export { TextReuseClusterPassages }
