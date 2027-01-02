import { BadRequest, NotFound } from '@feathersjs/errors'
import { ClientService, Id, Params } from '@feathersjs/feathers'
import { SlimUser } from '@/authentication.js'
import { SimpleSolrClient } from '@/internalServices/simpleSolr.js'
import { Filter } from '@/models/index.js'
import { AuthorizationBitmapsDTO, AuthorizationBitmapsKey } from '@/models/authorization.js'
import { PublicFindResponse } from '@/models/common.js'
import { ImageUrlRewriteRule } from '@/models/generated/app/configuration.js'
import { Image, MediaSource } from '@/models/generated/app/entities.js'
import type { Image as ImageDocument } from '@/models/consolidated/solr/index.js'
import { SolrNamespaces } from '@/solr.js'
import { ImpressoApplication } from '@/types.js'
import { getV3CompatibleIIIFUrl, sanitizeIiifImageUrl } from '@/util/iiif.js'
import { invertRecord } from '@/util/fn.js'
import { isTrue } from '@/util/queryParameters.js'
import { buildSolrQuery, SolrQueryNode } from '@/util/solr/queryBuilder.js'
import { getDailySeed, getRandomSort, getStableReplicaParams, isValidSeed } from '@/util/solr/randomSort.js'
import { vectorToCanonicalEmbedding } from '@/services/impresso-embedder/impresso-embedder.class.js'
import { MediaSources } from '@/services/media-sources/media-sources.class.js'
import { bigIntToBase64Bytes, OpenPermissions } from '@/util/bigint.js'
import visualContentSchema from '../../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l0.v1.schema.json' with { type: 'json' }
import techniqueSchema from '../../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l1.v1.schema.json' with { type: 'json' }
import communicationGoalSchema from '../../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l2.v1.schema.json' with { type: 'json' }
import visualContentTypeSchema from '../../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l3.v1.schema.json' with { type: 'json' }

const DefaultLimit = 10
export const ImageSimilarityVectorField: keyof ImageDocument = 'dinov2_emb_v1024' satisfies keyof ImageDocument

const OrderByParamToSolrFieldMap = {
  date: 'meta_date_dt asc',
  '-date': 'meta_date_dt desc',
  readingOrder: 'reading_order_i asc',
  '-readingOrder': 'reading_order_i desc',
}
type FieldOrderByParam = keyof typeof OrderByParamToSolrFieldMap
type OrderByParam = FieldOrderByParam | 'random'
/** Choices of the public API. */
export const PublicOrderByChoices = Object.keys(OrderByParamToSolrFieldMap) as FieldOrderByParam[]
/** Choices of the web app. Random order is not in the public API yet, because it ranks non-image regions last. */
export const OrderByChoices: OrderByParam[] = [...PublicOrderByChoices, 'random']

export interface FindQuery {
  similar_to_image_id?: string
  term?: string
  limit?: number
  offset?: number
  filters?: Filter[]
  order_by?: OrderByParam
  /** Seed of the random order. The seed of the day is used if it is missing. */
  seed?: string
  include_embeddings?: boolean
}

interface WithUser {
  user?: SlimUser
}

interface GetQueryParams {
  include_embeddings?: boolean
}
export type GetParams = Params<GetQueryParams> & WithUser

type ImageService = Pick<ClientService<Image, unknown, unknown, PublicFindResponse<Image>>, 'find' | 'get'>

export class Images implements ImageService {
  constructor(
    private app: ImpressoApplication,
    private readonly solrClient: SimpleSolrClient,
    private mediaSources: MediaSources,
    private rewriteRules: ImageUrlRewriteRule[]
  ) {}

  async find(params?: Params<FindQuery>): Promise<PublicFindResponse<Image>> {
    const limit = params?.query?.limit ?? DefaultLimit
    const offset = params?.query?.offset ?? 0
    const filters = params?.query?.filters ?? []

    const { query: extraQuery, filter: filterQueryParts } = buildSolrQuery(
      filters,
      SolrNamespaces.Images,
      this.app.get('solrConfiguration').namespaces ?? [],
      this.app.get('features') ?? {}
    )

    const queryParts: SolrQueryNode[] = []

    if ((params?.query?.term?.length ?? 0) !== 0) {
      queryParts.push(`caption_txt:${params?.query?.term}`)
    }

    if (params?.query?.similar_to_image_id) {
      const referenceId = params.query.similar_to_image_id
      const referenceImage = await this.getImageDocument(referenceId, [ImageSimilarityVectorField])
      const vector = referenceImage?.[ImageSimilarityVectorField] as number[]

      if (referenceImage == null || vector == null)
        return {
          data: [],
          pagination: {
            limit: limit ?? 0,
            offset: offset ?? 0,
            total: 0,
          },
        }

      queryParts.push({
        knn: { f: ImageSimilarityVectorField, topK: limit, query: JSON.stringify(vector) },
      })
    }

    const { query, filter } = combineQueryClauses([...queryParts, extraQuery], filterQueryParts)
    const { sort, params: sortParams } = getSort(params?.query, isKnnNode(query))

    const results = await this.solrClient.select<ImageDocument>(SolrNamespaces.Images, {
      body: {
        query,
        filter,
        limit,
        offset,
        ...(sort != null ? { sort } : {}),
        params: {
          // NOTE: required to prevent solr from failing with a 500.
          // No explanation.
          hl: false,
          ...sortParams,
        },
      },
    })

    const mediaSourceLookup = await this.mediaSources.getLookup()

    return {
      data:
        results?.response?.docs?.map(d =>
          toImage(d, mediaSourceLookup, this.rewriteRules, isTrue(params?.query?.include_embeddings))
        ) ?? [],
      pagination: {
        limit,
        offset,
        total: results?.response?.numFound ?? 0,
      },
    }
  }

  async get(id: Id, params?: GetParams): Promise<Image> {
    const imageDoc = await this.getImageDocument(String(id))
    if (imageDoc == null) throw new NotFound(`Image with id ${id} not found`)
    const mediaSourceLookup = await this.mediaSources.getLookup()

    return toImage(imageDoc, mediaSourceLookup, this.rewriteRules, isTrue(params?.query?.include_embeddings))
  }

  async getImageDocument(id: string, fields?: (keyof ImageDocument)[]): Promise<ImageDocument | undefined> {
    const result = await this.solrClient.selectOne<ImageDocument>(SolrNamespaces.Images, {
      body: { query: `id:${id}`, limit: 1, fields: fields != null ? fields?.join(',') : undefined },
    })
    return result
  }
}

/**
 * Similarity searches keep their ranking when a random order is requested.
 */
const getSort = (
  { order_by: orderBy, seed: requestedSeed }: Pick<FindQuery, 'order_by' | 'seed'> = {},
  isSimilaritySearch: boolean
): { sort?: string; params?: Record<string, string> } => {
  if (orderBy == null) return {}
  if (orderBy !== 'random') return { sort: OrderByParamToSolrFieldMap[orderBy] }

  const seed = String(requestedSeed ?? getDailySeed())
  if (!isValidSeed(seed)) throw new BadRequest('The seed must have 1 to 32 letters or digits')
  if (isSimilaritySearch) return {}

  // `image` sorts before `not_image`: non-image regions come last, but they are not excluded.
  return { sort: `type_l0_tp asc, ${getRandomSort(seed)}`, params: getStableReplicaParams(seed) }
}

const isKnnNode = (node: SolrQueryNode): boolean => typeof node === 'object' && 'knn' in node

/**
 * Combines the query clauses of an image search.
 *
 * A similarity (KNN) clause must be the main query, not part of a `bool` query. Solr only applies
 * the filters before the similarity search in that case. Otherwise it looks for the nearest images
 * in the whole index first and then drops those that do not match the filters.
 * See https://solr.apache.org/guide/solr/latest/query-guide/dense-vector-search.html
 */
const combineQueryClauses = (
  clauses: SolrQueryNode[],
  filter: SolrQueryNode[]
): { query: SolrQueryNode; filter: SolrQueryNode[] } => {
  const relevantClauses = clauses.filter(clause => clause !== '*:*')
  const knnClause = relevantClauses.find(isKnnNode)

  if (knnClause != null) {
    return { query: knnClause, filter: [...filter, ...relevantClauses.filter(clause => clause !== knnClause)] }
  }
  return { query: relevantClauses.length > 0 ? { bool: { must: relevantClauses } } : '*:*', filter }
}

type EmbeddingField = keyof Pick<ImageDocument, 'openclip_emb_v768' | 'dinov2_emb_v1024' | 'siglip_emb_v768'>

const EmbeddingsFieldsWithModelTag: [EmbeddingField, string][] = [
  ['openclip_emb_v768', 'openclip-768'],
  ['dinov2_emb_v1024', 'dinov2-1024'],
  ['siglip_emb_v768', 'siglip2-768'],
]

interface ImageTypeClassSchema {
  oneOf: { const: string | null; title: string }[]
}

const toLabels = ({ oneOf }: ImageTypeClassSchema): Record<string, string> =>
  Object.fromEntries(oneOf.flatMap(({ const: value, title }) => (value == null ? [] : [[value, title]])))

type ImageTypeField = keyof Pick<ImageDocument, 'type_l0_tp' | 'type_l1_tp' | 'type_l2_tp' | 'type_l3_tp'>

/**
 * Mapping of image type field to a mapping of their Solr values to their labels.
 * The labels are the titles in `impresso-schemas`.
 */
export const ImageTypeValueLookup: Record<ImageTypeField, Record<string, string>> = {
  type_l0_tp: toLabels(visualContentSchema),
  type_l1_tp: toLabels(techniqueSchema),
  type_l2_tp: toLabels(communicationGoalSchema),
  type_l3_tp: toLabels(visualContentTypeSchema),
}

/** Former labels, still accepted in filters so that existing links keep working. */
const FormerImageTypeLabels: Record<ImageTypeField, Record<string, string>> = {
  type_l0_tp: {
    'Not an Image': 'not_image',
    'Non-image region': 'not_image',
  },
  type_l1_tp: {
    Photograph: 'photograph',
    'Not a Photograph': 'not_photograph',
  },
  type_l2_tp: {
    'Informative or Illustrative': 'informative_or_illustrative',
  },
  type_l3_tp: {
    'Caricature or Humoristic Drawing': 'caricature_humoristic_drawing',
    'Comic Strip': 'comic_strip',
    'Illustrated Story': 'illustrated_story',
    'Technical Drawing': 'technical_drawing',
    'Human Representation - Fashion Visual': 'human_rep_fashion_visual',
    'Human Representation - Portrait': 'human_rep_portrait',
    'Human Representation - Scene': 'human_rep_scene',
    'Scenery or Landscape': 'scenery_landscape',
    'Map - Geological': 'map_geological',
    'Map - Geopolitical': 'map_geopolitical',
    'Map - Physical or Roadmap': 'map_physical_or_roadmap',
    'Map - Plan': 'map_plan',
    'Map - Weather': 'map_weather',
    'Weather Infographic': 'weather_infographic',
    'Non-Figurative Visual Content': 'non_figurative_visual_content',
    'Ornament or Illustrated Title': 'ornament_illustrated_title',
  },
}

/** Solr value of an image type given as a value, a label or a former label. */
export const toImageTypeValue = (field: ImageTypeField, valueOrLabel: string): string =>
  FormerImageTypeLabels[field][valueOrLabel] ?? invertRecord(ImageTypeValueLookup[field])[valueOrLabel] ?? valueOrLabel

type ImageTypes = NonNullable<Image['imageTypes']>

const ImageTypeKeys: [keyof ImageTypes, ImageTypeField][] = [
  ['visualContent', 'type_l0_tp'],
  ['technique', 'type_l1_tp'],
  ['communicationGoal', 'type_l2_tp'],
  ['visualContentType', 'type_l3_tp'],
]

/** Labels of the image types and the stored values behind them, for the levels with a value. */
const toTypes = (doc: ImageDocument): Pick<Image, 'imageTypes' | 'imageTypeValues'> => {
  const imageTypes: ImageTypes = {}
  const imageTypeValues: NonNullable<Image['imageTypeValues']> = {}
  for (const [key, field] of ImageTypeKeys) {
    const value = doc[field]
    if (value == null) continue
    imageTypes[key] = ImageTypeValueLookup[field][value] ?? value
    imageTypeValues[key] = value
  }
  return Object.keys(imageTypes).length > 0 ? { imageTypes, imageTypeValues } : {}
}

const toDataDomain = (value: string | undefined): NonNullable<Image['access']>['dataDomain'] =>
  value === 'pbl' || value === 'prt' ? value : 'prt'

const toCopyright = (value: string | undefined): NonNullable<Image['access']>['copyright'] =>
  value === 'pbl' || value === 'und' || value === 'nkn' || value === 'euo' || value === 'unk' || value === 'in_cpy'
    ? value
    : 'und'

const toImage = (
  doc: ImageDocument,
  mediaSources: Record<string, MediaSource>,
  rewriteRules: ImageUrlRewriteRule[],
  includeEmbeddings: boolean
): Image => {
  const embeddings = includeEmbeddings
    ? EmbeddingsFieldsWithModelTag.map(([field, modelTag]) => {
        const value = doc[field]
        if (value == null) return undefined
        return vectorToCanonicalEmbedding(value, modelTag)
      }).filter(v => v != null)
    : undefined

  return {
    id: doc.id!,
    ...(doc.linked_ci_s != null ? { contentItemId: doc.linked_ci_s } : {}),
    issueId: doc.meta_issue_id_s!,
    previewUrl: getV3CompatibleIIIFUrl(sanitizeIiifImageUrl(doc.iiif_url_s, rewriteRules))!,
    date: doc.meta_date_dt!,
    ...(doc.caption_txt != null ? { caption: doc.caption_txt?.join('\n') } : {}),
    ...(doc.page_nb_is != null ? { pageNumbers: doc.page_nb_is } : {}),
    mediaSourceRef: {
      id: doc.meta_journal_s!,
      name: mediaSources[doc.meta_journal_s!]?.name,
      type: 'newspaper',
    },
    ...toTypes(doc),
    ...(embeddings != null && embeddings.length > 0 ? { embeddings } : {}),
    // Authorization information
    [AuthorizationBitmapsKey]: {
      explore: BigInt(doc.rights_bm_explore_l ?? 0),
      getImages: BigInt(doc.rights_bm_get_img_l ?? 0),
      getTranscript: BigInt(doc.rights_bm_get_tr_l ?? 0),
    } satisfies AuthorizationBitmapsDTO,
    access: {
      copyright: toCopyright(doc.rights_copyright_s),
      dataDomain: toDataDomain(doc.rights_data_domain_s),
      accessBitmaps: {
        explore: bigIntToBase64Bytes(BigInt(doc.rights_bm_explore_l ?? OpenPermissions)),
        getTranscript: bigIntToBase64Bytes(BigInt(doc.rights_bm_get_tr_l ?? OpenPermissions)),
        getImages: bigIntToBase64Bytes(BigInt(doc.rights_bm_get_img_l ?? OpenPermissions)),
      },
    },
  } satisfies Image
}
