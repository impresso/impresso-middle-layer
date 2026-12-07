import { HookFunction, HookOptions } from '@feathersjs/feathers'
import { SolrMappings } from '@/data/constants.js'
import {
  ContextCondtition,
  ImpressoAppHookContext,
  inPublicApi,
  inPublicApiOrWhen,
  inWebAppApi,
  inWebAppApiUnless,
} from '@/hooks/appMode.js'
import { authenticateAround as authenticate } from '@/hooks/authenticate.js'
import { displayQueryParams, queryWithCommonParams, utils, validate, validateEach } from '@/hooks/params.js'
import { rateLimit } from '@/hooks/rateLimiter.js'
import {
  RedactionPolicy,
  redactResponse,
  redactResponseDataItem,
  unlessHasPermission,
  unlessHasPermissionAndWithinQuota,
  attachUserAccessRights,
} from '@/hooks/redaction.js'
import { filtersToSolrQuery, termToSolrFilter } from '@/hooks/search.js'
import { transformResponse, transformResponseDataItem } from '@/hooks/transformation.js'
import { transformBaseFind } from '@/transformers/base.js'
// import { transformContentItem } from '@/transformers/contentItem.js'
import { ImpressoApplication } from '@/types.js'
import { loadYamlFile } from '@/util/yaml.js'
import { eachFilterValidator } from '@/services/search/search.validators.js'
import { ContentItemService } from '@/services/content-items/content-items.class.js'
import { fileURLToPath } from 'url'
import { dirname } from 'path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/**
 * Redaction policy that removes fields we don't want to expose in the Public API
 * regardless of the permissions of the user.
 */
export const contentItemBlanketRedactionPolicyPublicApi = loadYamlFile(
  `${__dirname}/resources/contentItemBlanketRedactionPolicyPublicApi.yml`
) as RedactionPolicy

/**
 * Redaction policy that removes fields we don't want to redact in the Public API
 * when the user has no permissions.
 */
export const contentItemUnauthorisedRedactionPolicyPublicApi = loadYamlFile(
  `${__dirname}/resources/contentItemUnauthorisedRedactionPolicyPublicApi.yml`
) as RedactionPolicy

export const contentItemRedactionPolicyWebApp = loadYamlFile(
  `${__dirname}/resources/contentItemRedactionPolicyWebApp.yml`
) as RedactionPolicy

type OrderBy =
  | 'date'
  | 'relevance'
  | 'id'
  | 'issue'
  | 'page'
  | 'newspaper'
  | 'hasTextContents'
  | 'ocrQuality'
  | 'topicRelevance'
  | 'readingOrder'
type ReverseOrderBy = `-${OrderBy}`
type FullOrderBy = OrderBy | ReverseOrderBy

const OrderByChoices: OrderBy[] = [
  'date',
  'relevance',
  'id',
  'issue',
  'page',
  'newspaper',
  'hasTextContents',
  'ocrQuality',
  'topicRelevance',
  'readingOrder',
]
const FullOrderByChoices: FullOrderBy[] = [...OrderByChoices, ...OrderByChoices.map(o => `-${o}`)] as FullOrderBy[]

interface Params {
  order_by?: string | string[]
  include_embeddings?: boolean
  include_transcript?: boolean
  include_user_access_rights?: boolean
  term?: string
  nextCursorMark?: string
}

/**
 * Condition that checks if the request orgiginated from another internal service
 * that wants the public API behavior.
 */
const whenCalledInternallyAsPublicApi: ContextCondtition<ContentItemService> = (
  context: ImpressoAppHookContext<ContentItemService>
) => {
  return context.params.asPublicApi === true
}

/**
 * After hooks of the `find` method.
 * Exported separately so that the redaction behaviour can be tested in isolation.
 */
export const contentItemsAfterFindHooks: HookFunction<ImpressoApplication, ContentItemService>[] = [
  displayQueryParams(['filters']),
  transformResponse(transformBaseFind),

  ...inPublicApiOrWhen(
    [
      // Attach the access rights of the current user (bitmap alignment, no
      // quota) to every item.
      attachUserAccessRights(),
      redactResponseDataItem(contentItemBlanketRedactionPolicyPublicApi),
      // NOTE: Do not check quota in find - transcript is not included
      redactResponseDataItem(
        contentItemUnauthorisedRedactionPolicyPublicApi,
        unlessHasPermissionAndWithinQuota('getTranscript')
      ),
    ],
    whenCalledInternallyAsPublicApi
  ),
  // Internal callers asking for the public API behaviour (e.g. the CSV export job)
  // must be governed by the public API permissions only.
  ...inWebAppApiUnless(
    [redactResponseDataItem(contentItemRedactionPolicyWebApp, unlessHasPermission('explore'))],
    whenCalledInternallyAsPublicApi
  ),
]

export default {
  around: {
    all: [authenticate({ allowUnauthenticated: true }), rateLimit()],
  },
  before: {
    find: [
      validate<Params>({
        order_by: {
          before: d => {
            if (typeof d === 'string') {
              return d.split(',')
            }
            return d
          },
          choices: FullOrderByChoices,
          transform: d => {
            if (d == null) return d
            return utils.toOrderBy(Array.isArray(d) ? d[0] : d, SolrMappings.search.orderBy, true)
          },
          after: d => {
            if (Array.isArray(d)) {
              return d.join(',')
            }
            return d
          },
          defaultValue: '-ocrQuality',
        },
        include_embeddings: {
          required: false,
          defaultValue: 'false',
          transform: d => String(d) === 'true',
        },
        include_transcript: {
          required: false,
          defaultValue: 'false',
          transform: d => String(d) === 'true',
        },
        include_user_access_rights: {
          required: false,
          defaultValue: 'false',
          transform: d => String(d) === 'true',
        },
        term: {
          required: false,
          min_length: 1,
          max_length: 200,
        },
        nextCursorMark: {
          required: false,
          min_length: 1,
          max_length: 1000,
        },
      }),
      validateEach('filters', eachFilterValidator, {
        required: false,
      }),
      termToSolrFilter('term'),
      filtersToSolrQuery(),
      queryWithCommonParams(),
    ],
  },

  after: {
    find: contentItemsAfterFindHooks,
    get: [
      ...inPublicApi([
        // Attach the access rights of the current user (bitmap alignment, no
        // quota) to the item.
        attachUserAccessRights(),
        redactResponse(contentItemBlanketRedactionPolicyPublicApi),
        redactResponse(
          contentItemUnauthorisedRedactionPolicyPublicApi,
          unlessHasPermissionAndWithinQuota('getTranscript', 'id')
        ),
      ]),
      ...inWebAppApi([redactResponse(contentItemRedactionPolicyWebApp, unlessHasPermission('explore'))]),
    ],
  },
} as HookOptions<ImpressoApplication, ContentItemService>
