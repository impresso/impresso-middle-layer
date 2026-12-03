import { ServiceSwaggerOptions } from 'feathers-swagger'
import type { MethodParameter } from '@/util/openapi.js'
import { getStandardParameters, getStandardResponses } from '@/util/openapi.js'

export const includeEmbeddingsParameter = {
  in: 'query',
  name: 'include_embeddings',
  required: false,
  schema: {
    type: 'boolean',
  },
  description: 'Whether to include embeddings in the response (default: `false`)',
} satisfies MethodParameter

export const includeTranscriptParameter = {
  in: 'query',
  name: 'include_transcript',
  required: false,
  schema: {
    type: 'boolean',
  },
  description: 'Whether to include transcript in the response (default: `false`)',
} satisfies MethodParameter

export const includeUserAccessRightsParameter = {
  in: 'query',
  name: 'include_user_access_rights',
  required: false,
  schema: {
    type: 'boolean',
    default: false,
  },
  description:
    'Whether to include the user access rights (`access.userAccessRights`) in the response (default: `false`)',
} satisfies MethodParameter

const findParameters: MethodParameter[] = [
  {
    in: 'query',
    name: 'resolve',
    required: false,
    schema: {
      type: 'string',
      enum: ['collection', 'tags'],
    },
    description: 'TODO',
  },
  {
    in: 'query',
    name: 'order_by',
    required: false,
    schema: {
      type: 'string',
      enum: ['-date', 'date', '-relevance', 'relevance', 'readingOrder', '-readingOrder'],
    },
    description: 'Order by term',
  },
  includeEmbeddingsParameter,
  includeTranscriptParameter,
  ...getStandardParameters({ method: 'find' }),
]

const getParameters: MethodParameter[] = [includeEmbeddingsParameter, includeUserAccessRightsParameter]

/**
 * NOTE: Keep this in sync with validators in search.hooks.ts
 */
export const docs: ServiceSwaggerOptions = {
  description: 'Content items',
  securities: ['get'],
  operations: {
    // Duplicate of /search
    // find: {
    //   operationId: 'findContentItem',
    //   description: 'Find content items that match the given query',
    //   parameters: findParameters,
    //   responses: getStandardResponses({
    //     method: 'find',
    //     schema: 'ContentItem',
    //   }),
    // },
    get: {
      operationId: 'getContentItem',
      description: 'Get a content item by its ID',
      parameters: [
        {
          in: 'path',
          name: 'id',
          required: true,
          schema: {
            type: 'string',
          },
          description: 'ID of the content item',
        },
        ...getParameters,
      ],
      responses: getStandardResponses({
        method: 'get',
        schema: 'ContentItem',
      }),
    },
  },
}
